import { UnrecoverableError, type Job } from "bullmq";
import mongoose, { type Types } from "mongoose";
import { HttpError } from "@/lib/http";
import type { JobData } from "@/lib/infra/queues";
import { explainCellForJob, isLevel, isMode } from "@/lib/ai-learning/explain-cell";
import { readNodeId } from "@/lib/syllabus-mapping/resolve";
import type { AttemptRow } from "@/lib/test-results";
import TestAttempt from "@/models/TestAttempt";
import TestRoom, { type TestRoomDoc } from "@/models/TestRoom";
import User from "@/models/User";
import { RULES } from "./classify";
import { generateQuestionExplanation, questionKey } from "./question-explain";
import { PRIORITY, aiModel, queueTopic, readyTopics, topicJobKey } from "./queue";
import { cellOf, contentFailed, contentReady, questionCounts } from "./test-insights";
import { generateTeacherNotes } from "./teacher-notes";
import { topicPerformance } from "@/lib/test-results";

// The ai queue's handlers (registered in src/worker/registry.ts). Each makes one piece of
// content, keeps it, and tells waiting students when their study plan is complete.
// A request the job can never satisfy (a topic outside the syllabus, a question with no
// answer key) fails at once; a model that is down or a reply that fails its checks is tried again.

const db = () => mongoose.connection.db!;

async function final<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HttpError && error.status < 500) throw new UnrecoverableError(error.message);
    throw error;
  }
}

type Run = Pick<Job, "attemptsMade" | "opts">;

/** Makes a piece students may be waiting for. When its last try fails they stop waiting for it, so one refused explanation never holds back the rest. */
async function making<T>(key: () => string | null, job: Run | undefined, work: () => Promise<T>): Promise<T> {
  try {
    return await final(work);
  } catch (error) {
    const last = error instanceof UnrecoverableError || (job?.attemptsMade ?? 0) + 1 >= (job?.opts.attempts ?? 1);
    const waitingFor = last ? key() : null;
    if (waitingFor) await contentFailed(db(), [waitingFor]).catch(() => undefined);
    throw error;
  }
}

/** Topic recipes made ahead for every topic (plan Phase 2): Foundation simply, Developing by example. */
export const PREGEN_RECIPES = [
  { level: "Foundation", mode: "simpler" },
  { level: "Developing", mode: "example" },
] as const;
/** At most this many new jobs per night: about what one CPU model makes in a night. */
const PREGEN_PER_RUN = Number(process.env.QUEST_AI_PREGEN_PER_NIGHT) || 60;

export const AI_HANDLERS = {
  topic: async ({ cell, level, mode, force }: JobData["ai"]["topic"], job?: Run) =>
    making(() => topicJobKey(cell, level, mode), job, async () => {
      const out = await explainCellForJob(db(), cell, isLevel(level) ? level : null, isMode(mode) ? mode : "simpler", { force });
      await contentReady(db(), [topicJobKey(cell, level, mode)]);
      return { contentId: out?.contentId ?? null };
    }),

  question: async ({ testId, index, force }: JobData["ai"]["question"], job?: Run) => {
    let key: string | null = null;
    return making(() => key, job, async () => {
      const test = await TestRoom.findById(testId).select("questions").lean<Pick<TestRoomDoc, "questions">>();
      const q = test?.questions?.[index];
      if (!q) throw new HttpError(404, "The question is gone.");
      key = questionKey(q);
      const stored = await generateQuestionExplanation(db(), q, { force });
      await contentReady(db(), [stored.id]);
      return { contentId: stored.id };
    });
  },

  teacher: async ({ testId, subject, chapter, topic, force }: JobData["ai"]["teacher"]) =>
    final(async () => {
      const test = (await TestRoom.findById(testId).lean()) as TestRoomDoc | null;
      if (!test) throw new HttpError(404, "The test is gone.");
      const attempts = await TestAttempt.find({ testId: test._id, tuitionId: test.tuitionId, submittedAt: { $ne: null } }).select("studentId answers submittedAt").lean<AttemptRow[]>();
      const row = topicPerformance(test, attempts, RULES.testClass).find((t) => t.subject === subject && t.chapter === chapter && t.topic === topic);
      const indexes = test.questions.map((q, i) => ({ q, i })).filter(({ q }) => (q.chapter ?? "").trim() === chapter && (q.topic ?? "").trim() === topic).map(({ i }) => i);
      const notes = await generateTeacherNotes(db(), testId, { subject, chapter, topic }, attempts.length, row?.shown ?? null, questionCounts(test, attempts, indexes), { force });
      return { contentId: notes.id };
    }),

  /**
   * Night-time filler: topics recent tests used first (for the programs of the students who took
   * them), then the rest of the grounded syllabus, two recipes each, at the lowest priority.
   */
  pregenerate: async () => {
    if (!aiModel()) return { off: true };
    const wanted = new Map<string, { cell: string; level: string; mode: string }>();
    const want = (cell: string | null) => {
      if (!cell || readNodeId(cell).status !== "ok") return;
      for (const r of PREGEN_RECIPES) wanted.set(topicJobKey(cell, r.level, r.mode), { cell, level: r.level, mode: r.mode });
    };
    const since = new Date(Date.now() - 60 * 86_400_000);
    const tests = await TestRoom.find({ resultsReleasedAt: { $gte: since } }).select("_id standard questions.subject questions.standard questions.chapter questions.topic").limit(300).lean<(Pick<TestRoomDoc, "questions" | "standard"> & { _id: Types.ObjectId })[]>();
    for (const test of tests) {
      const takers = await TestAttempt.distinct("studentId", { testId: test._id, submittedAt: { $ne: null } });
      const programs = new Set((await User.find({ _id: { $in: takers } }).select("program track").lean<{ program?: string; track?: string }[]>()).map((u) => u.program || u.track));
      for (const program of programs) for (const q of test.questions) want(cellOf(program ?? null, q, test.standard));
    }
    // Then the rest of the syllabus that has NCERT evidence (as scripts/ncert/explain-batch.mts selects it).
    const evidence = await db()
      .collection("ai_syllabus_mappings")
      .find({ kind: "mapping", "data.layer": "topic-evidence", "data.scope": "in-syllabus" }, { projection: { _id: 0, identity: 1, "data.questionCount": 1 } })
      .sort({ "data.questionCount": -1 })
      .limit(5000)
      .toArray();
    for (const r of evidence) want(String(r.identity ?? "").replace(/^evidence:/, ""));

    const ready = await readyTopics(db(), [...wanted.keys()]);
    let queued = 0;
    for (const [key, item] of wanted) {
      if (queued >= PREGEN_PER_RUN) break;
      if (ready.has(key)) continue;
      if ((await queueTopic(item, PRIORITY.background)).queued) queued++;
    }
    return { wanted: wanted.size, ready: ready.size, queued };
  },
};
