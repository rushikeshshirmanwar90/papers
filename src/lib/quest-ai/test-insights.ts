import type { Db } from "mongodb";
import mongoose, { Types } from "mongoose";
import { outOfSyllabus } from "@/lib/exam-scope";
import { enqueue, jobInfo } from "@/lib/infra/queues";
import { pushOnce } from "@/lib/push";
import { bankNodeId } from "@/lib/syllabus-mapping/build";
import { compareInSyllabus } from "@/lib/syllabus-order";
import { schoolSubjectOf, topicStatsByStudent, type TopicStat } from "@/lib/topic-stats";
import { topicPerformance, statusOfAnswer, type AttemptRow } from "@/lib/test-results";
import TestAttempt from "@/models/TestAttempt";
import TestRoom, { type TestQuestion, type TestRoomDoc } from "@/models/TestRoom";
import User from "@/models/User";
import { LEVEL_LABELS, RULES, bothViews, explanationLevel, fromLegacy, type QuestLevel } from "./classify";
import { explainable, questionKey, readyQuestions } from "./question-explain";
import { PRIORITY, aiModel, aiQueueReady, priorityFor, queueQuestion, queueTeacher, queueTopic, readyTopics, topicJobKey } from "./queue";
import { findTeacherNotes, notesId, type QuestionCounts } from "./teacher-notes";

// After a test (Quest AI plan §3, §5.2): every student's topics in two views, This test
// and Overall, by the shared rule (classify.ts); the questions they got wrong; and the AI
// content each needs. The classification is plain code and costs nothing, so it is also
// worked out on every read: a student who practises sees a topic move up at once.
//
// The tests:insights job (run when results are released) does the same for the whole class,
// keeps a snapshot per student (ai_test_insights) and puts the missing content on the ai
// queue, most-needed first. When a student's last missing piece is made, they get one
// "Your study plan is ready" notification (TEST_RESULTS_PUSH=true).

export const INSIGHTS = "ai_test_insights";
export const INSIGHT_RUNS = "ai_test_insight_runs";

/** A release older than this is prepared quietly: nobody is notified about a test from weeks ago. */
const NOTIFY_WITHIN_MS = 7 * 86_400_000;
/** "Being prepared" is shown for this long after the run at most. */
const PREPARING_MS = 24 * 3_600_000;

export type ExplainMode = "simpler" | "example" | "detailed";
export type Action = "study" | "practise" | "go-deeper" | "check";

export interface InsightTopic {
  key: string;
  subject: string;
  chapter: string;
  topic: string;
  label: string;
  /** The Learn page's id for this topic (JSON [version, subject, class, chapter, topic, ""]); null when it can't be opened. */
  cell: string | null;
  thisTest: { level: QuestLevel; label: string; asked: number; answered: number; correct: number; accuracy: number | null; shown: number | null; notAttempted: boolean };
  overall: { level: QuestLevel; label: string; answered: number; accuracy: number | null };
  /** "Weak in this test · Getting there overall". */
  line: string;
  /** The level the explanation is written for (Overall when known, else This test) and its style. */
  explainLevel: "Foundation" | "Developing" | "Proficient" | null;
  mode: ExplainMode;
  action: Action;
  /** Test question indexes answered wrong, and skipped. */
  wrong: number[];
  skipped: number[];
}

const MODE: Record<QuestLevel, ExplainMode> = { weak: "simpler", "getting-there": "example", strong: "detailed", "not-enough": "simpler" };
const ACTION: Record<QuestLevel, Action> = { weak: "study", "getting-there": "practise", strong: "go-deeper", "not-enough": "check" };
const ORDER: QuestLevel[] = ["weak", "getting-there", "strong", "not-enough"];
const low = (s: string) => s.trim().toLowerCase();
const keyOf = (subject: string, chapter: string, topic: string) => `${subject}|${low(chapter)}|${low(topic)}`;

/** "11th", "11" → the bank's "11th"; null for anything else. */
const bankStandard = (s: string | undefined | null) => (s === "11" || s === "11th" ? "11th" : s === "12" || s === "12th" ? "12th" : null);

/** The Learn page id of a test question's topic, for a student of this program; null when it isn't a JEE/NEET syllabus topic. */
export function cellOf(program: string | null | undefined, q: Pick<TestQuestion, "subject" | "standard" | "chapter" | "topic">, testStandard?: string) {
  const standard = bankStandard(q.standard) ?? bankStandard(testStandard);
  const chapter = (q.chapter ?? "").trim();
  if ((program !== "JEE" && program !== "NEET") || !standard || !chapter) return null;
  const topic = (q.topic ?? "").trim();
  if (outOfSyllabus(standard, chapter, topic || null)) return null;
  return bankNodeId(program, schoolSubjectOf((q.subject ?? "").trim()), standard, chapter, topic);
}

type InsightTest = Pick<TestRoomDoc, "questions" | "marksPerQuestion" | "negativeMarks" | "durationMinutes" | "closesAt"> & { standard?: string };

/** One student's topics from one test, both views. Pure. */
export function buildStudentTopics(test: InsightTest, attempt: Pick<AttemptRow, "answers">, overall: TopicStat[], program: string | null): InsightTopic[] {
  const rows = topicPerformance(test, [attempt as AttemptRow], RULES.test).filter((t) => t.classified);
  const byKey = new Map(overall.map((s) => [keyOf(s.subject, s.chapter, s.topic), s]));
  const answers = new Map((attempt.answers ?? []).map((a) => [a.index, a]));
  const questionsOf = new Map<string, { wrong: number[]; skipped: number[]; first: TestQuestion }>();
  test.questions.forEach((q, index) => {
    const chapter = (q.chapter ?? "").trim();
    const topic = (q.topic ?? "").trim();
    if (!chapter && !topic) return;
    const key = keyOf(schoolSubjectOf((q.subject ?? "").trim()), chapter, topic);
    const entry = questionsOf.get(key) ?? { wrong: [], skipped: [], first: q };
    const status = statusOfAnswer(answers.get(index));
    if (status === "incorrect") entry.wrong.push(index);
    if (status === "unanswered" && explainable(q)) entry.skipped.push(index);
    questionsOf.set(key, entry);
  });
  return rows
    .map((t): InsightTopic => {
      const key = keyOf(t.subject, t.chapter, t.topic);
      const stat = byKey.get(key);
      const overallLevel: QuestLevel = stat ? (stat.questLevel ?? fromLegacy(stat.level)) : "not-enough";
      const qs = questionsOf.get(key);
      return {
        key,
        subject: t.subject,
        chapter: t.chapter,
        topic: t.topic,
        label: t.label,
        cell: qs ? cellOf(program, qs.first, test.standard) : null,
        thisTest: { level: t.questLevel, label: LEVEL_LABELS[t.questLevel], asked: t.attempted + (qs?.skipped.length ?? 0), answered: t.attempted, correct: t.correct, accuracy: t.accuracy, shown: t.shown, notAttempted: t.notAttempted },
        overall: { level: overallLevel, label: LEVEL_LABELS[overallLevel], answered: stat?.answered ?? 0, accuracy: stat && stat.answered ? stat.accuracy : null },
        line: bothViews(t.questLevel, overallLevel),
        explainLevel: explanationLevel(t.questLevel, overallLevel),
        mode: MODE[t.questLevel],
        action: ACTION[t.questLevel],
        wrong: qs?.wrong ?? [],
        skipped: qs?.skipped ?? [],
      };
    })
    .sort((a, b) => ORDER.indexOf(a.thisTest.level) - ORDER.indexOf(b.thisTest.level) || (a.thisTest.shown ?? 0) - (b.thisTest.shown ?? 0) || compareInSyllabus({ ...a, standard: test.standard }, { ...b, standard: test.standard }) || a.label.localeCompare(b.label));
}

/** The topic explanations a student's topics call for: weak ones simply, Getting there by example (plan §3.2). Strong ones only on request. */
export const contentNeeds = (topics: InsightTopic[]) =>
  topics.filter((t) => t.cell && (t.thisTest.level === "weak" || t.thisTest.level === "getting-there")).map((t) => ({ cell: t.cell!, level: t.explainLevel, mode: t.mode }));

type Program = { program?: string | null; track?: string | null };
const programOf = (u: Program | null | undefined) => u?.program || u?.track || null;
const ATTEMPT_FIELDS = "studentId tuitionId answers submittedAt";

/** Whether the AI has run, is off or is queued for a piece: what the card shows next to each topic. */
export type Availability = "ready" | "preparing" | "on-request" | "off";

/**
 * One student's insights, worked out now. The caller has checked the test is released and the
 * attempt is this student's own.
 */
export async function studentInsights(db: Db, test: TestRoomDoc, attempt: AttemptRow & { tuitionId: Types.ObjectId }) {
  const [user, stats] = await Promise.all([
    User.findById(attempt.studentId).select("program track").lean<Program>(),
    topicStatsByStudent([attempt.studentId]),
  ]);
  const topics = buildStudentTopics(test, attempt, stats.get(String(attempt.studentId)) ?? [], programOf(user));
  const model = aiModel();
  const background = await aiQueueReady();
  const keys = topics.map((t) => (t.cell ? topicJobKey(t.cell, t.explainLevel, t.mode) : null));
  const ready = model ? await readyTopics(db, keys.filter((k): k is string => !!k)) : new Map<string, string>();
  const wrongKeys = topics.flatMap((t) => t.wrong.map((index) => ({ index, key: model ? questionKey(test.questions[index], model) : "" })));
  const readyQs = model ? await readyQuestions(db, wrongKeys.map((w) => w.key)) : new Set<string>();
  // Make sure the release's job has prepared this test: cheap, and it no-ops once done.
  const starting = background && (await ensureInsightsJob(db, String(test._id)));
  // "Being prepared" only for what really is on its way: what this student's snapshot still waits for, or everything needed while the job is about to run.
  const snapshot = background
    ? await db.collection<{ _id: string; pending?: string[]; notify?: boolean; notifiedAt?: Date | null }>(INSIGHTS).findOne({ _id: `${String(test._id)}-${String(attempt.studentId)}` }, { projection: { pending: 1, notify: 1, notifiedAt: 1 } })
    : null;
  const pending = new Set(snapshot?.pending ?? []);
  // A preparation older than a day is over, whatever became of its jobs (they may have failed twice): the student can ask again.
  const run = background ? await db.collection<{ at?: Date }>(INSIGHT_RUNS).findOne({ _id: String(test._id) as never }, { projection: { at: 1 } }).catch(() => null) : null;
  const fresh = !!run?.at && Date.now() - new Date(run.at).getTime() < PREPARING_MS;
  const availability = (key: string | null, needed: boolean): Availability =>
    !model ? "off" : key && ready.has(key) ? "ready" : needed && background && (starting || (fresh && !!key && pending.has(key))) ? "preparing" : "on-request";
  return {
    testId: String(test._id),
    title: test.title,
    ai: model ? (background ? "background" : "on-request") : "off",
    /** They will get "Your study plan is ready": the app promises a notification only then. */
    willNotify: !starting && !!snapshot?.notify && !snapshot.notifiedAt && pending.size > 0,
    topics: topics.map((t, i) => {
      const needed = !!t.cell && (t.thisTest.level === "weak" || t.thisTest.level === "getting-there");
      return {
        ...t,
        explanation: { status: availability(keys[i], needed), contentId: keys[i] ? ready.get(keys[i]!) ?? null : null },
        mistakes: t.wrong.map((index) => ({ index, ready: readyQs.has(wrongKeys.find((w) => w.index === index)!.key) })),
      };
    }),
    counts: Object.fromEntries(ORDER.map((l) => [l, topics.filter((t) => t.thisTest.level === l).length])) as Record<QuestLevel, number>,
  };
}

type InsightRun = { _id: string; ai?: boolean; queued?: number };
/**
 * Whether a test needs its insights job (again). A run made while the AI was off, or with Redis failing,
 * classified the students but queued nothing: it is done again once the AI can work. Runs from before `ai`
 * was recorded count as prepared when they queued something.
 */
export const needsRun = (run: InsightRun | null | undefined, background: boolean) => !run || (background && !(run.ai ?? (run.queued ?? 0) > 0));

/** Adds the release's insights job (its id is fixed) unless it has prepared this test already. True when it was added. The caller has checked the AI queue is ready. */
export async function ensureInsightsJob(db: Db, testId: string) {
  try {
    if (!needsRun(await db.collection<InsightRun>(INSIGHT_RUNS).findOne({ _id: testId }), true)) return false;
  } catch {
    return false;
  }
  return (await enqueue("tests", "insights", { testId }, { jobId: `insights-${testId}` })).queued;
}

// ─── The release job ─────────────────────────────────────────────────────────

type Need = { cell: string; level: string | null; mode: string; students: number };

/** How many chose each option of each question in a topic, from the finalized attempts: counts only. */
export function questionCounts(test: Pick<TestRoomDoc, "questions">, attempts: Pick<AttemptRow, "answers">[], indexes: number[]): QuestionCounts[] {
  return indexes.map((index) => {
    const q = test.questions[index];
    const chosen: Record<string, number> = {};
    const options: Record<string, string> = {};
    for (const l of ["A", "B", "C", "D"]) {
      const text = (q[`option${l}` as "optionA"] ?? "").trim();
      if (text) {
        options[l] = text;
        chosen[l] = 0;
      }
    }
    let skipped = 0;
    for (const a of attempts) {
      const answer = (a.answers ?? []).find((x) => x.index === index);
      if (!answer?.selected) skipped++;
      else chosen[answer.selected] = (chosen[answer.selected] ?? 0) + 1;
    }
    return { questionText: q.questionText, options, correctAnswer: q.correctAnswer, chosen, skipped };
  });
}

/**
 * The tests:insights job: classifies every student who took the test (code only), keeps a snapshot
 * each, and queues the content that is missing: topic explanations (most weak students first),
 * mistake explanations (most students wrong first) and teacher notes for the class's weak topics.
 */
export async function computeTestInsights(testId: string) {
  const db = mongoose.connection.db!;
  const test = (await TestRoom.findById(testId).lean()) as (TestRoomDoc & { _id: Types.ObjectId }) | null;
  if (!test || !test.resultsReleasedAt) return { skipped: "not released" };
  const attempts = await TestAttempt.find({ testId: test._id, tuitionId: test.tuitionId, submittedAt: { $ne: null } }).select(ATTEMPT_FIELDS).lean<(AttemptRow & { tuitionId: Types.ObjectId })[]>();
  const ids = attempts.map((a) => a.studentId);
  const [users, stats] = await Promise.all([
    User.find({ _id: { $in: ids } }).select("program track").lean<(Program & { _id: Types.ObjectId })[]>(),
    topicStatsByStudent(ids),
  ]);
  const programs = new Map(users.map((u) => [String(u._id), programOf(u)]));
  const model = aiModel();

  const topicNeeds = new Map<string, Need>();
  const questionNeeds = new Map<string, { index: number; students: number }>();
  const perStudent: { studentId: Types.ObjectId; topics: InsightTopic[]; keys: string[] }[] = [];
  for (const attempt of attempts) {
    const topics = buildStudentTopics(test, attempt, stats.get(String(attempt.studentId)) ?? [], programs.get(String(attempt.studentId)) ?? null);
    const keys: string[] = [];
    if (model) {
      for (const need of contentNeeds(topics)) {
        const key = topicJobKey(need.cell, need.level, need.mode);
        const entry = topicNeeds.get(key) ?? { ...need, students: 0 };
        entry.students += 1;
        topicNeeds.set(key, entry);
        keys.push(key);
      }
      for (const index of topics.flatMap((t) => t.wrong)) {
        const q = test.questions[index];
        if (!explainable(q)) continue;
        const key = questionKey(q, model);
        const entry = questionNeeds.get(key) ?? { index, students: 0 };
        entry.students += 1;
        questionNeeds.set(key, entry);
        keys.push(key);
      }
    }
    perStudent.push({ studentId: attempt.studentId, topics, keys });
  }

  // What is stored already isn't queued, and isn't waited for.
  const readyT = model ? await readyTopics(db, [...topicNeeds.keys()]) : new Map();
  const readyQ = model ? await readyQuestions(db, [...questionNeeds.keys()]) : new Set<string>();
  const pendingKeys = new Set([...topicNeeds.keys()].filter((k) => !readyT.has(k)).concat([...questionNeeds.keys()].filter((k) => !readyQ.has(k))));

  const background = model ? await aiQueueReady() : false;
  const now = new Date();
  const notify = background && process.env.TEST_RESULTS_PUSH === "true" && now.getTime() - test.resultsReleasedAt.getTime() < NOTIFY_WITHIN_MS;
  if (perStudent.length) {
    await db.collection(INSIGHTS).bulkWrite(
      perStudent.map((s) => {
        const pending = [...new Set(s.keys.filter((k) => pendingKeys.has(k)))];
        return {
          updateOne: {
            filter: { _id: `${testId}-${String(s.studentId)}` as never },
            update: {
              $set: {
                testId: test._id,
                studentId: s.studentId,
                tuitionId: test.tuitionId,
                title: test.title,
                topics: s.topics.map(({ key, label, cell, thisTest, overall, explainLevel, mode, wrong }) => ({ key, label, cell, level: thisTest.level, overall: overall.level, explainLevel, mode, wrong })),
                weakCells: s.topics.filter((t) => t.thisTest.level === "weak" && t.cell).map((t) => t.cell),
                pending,
                releasedAt: test.resultsReleasedAt,
                computedAt: now,
                // Only a student still waiting for something gets the "study plan is ready" message later.
                notify: notify && pending.length > 0,
              },
              $setOnInsert: { notifiedAt: null },
            },
            upsert: true,
          },
        };
      }),
      { ordered: false }
    );
  }
  // Queued once the snapshots are written, so a piece made at once still finds who waits for it.
  let queued = 0;
  let missed = 0; // Redis didn't take it: the sweep runs this again
  const count = (added: { queued: boolean }) => void (added.queued ? queued++ : missed++);
  if (background) {
    for (const [key, need] of topicNeeds) if (!readyT.has(key)) count(await queueTopic(need, priorityFor(PRIORITY.testTopic, need.students)));
    for (const [key, need] of questionNeeds) if (!readyQ.has(key)) count(await queueQuestion(key, { testId, index: need.index }, priorityFor(PRIORITY.question, need.students)));
    // The class's weak topics (a class on one test): re-teaching notes for the teachers.
    for (const t of classWeakTopics(test, attempts)) {
      const id = notesId(testId, t);
      if (!(await findTeacherNotes(db, id))) count(await queueTeacher(id, { testId, subject: t.subject, chapter: t.chapter, topic: t.topic }));
    }
  }

  await db.collection(INSIGHT_RUNS).updateOne({ _id: testId as never }, { $set: { at: now, students: perStudent.length, queued, ai: background && !missed } }, { upsert: true });
  return { students: perStudent.length, topics: topicNeeds.size, questions: questionNeeds.size, queued };
}

/** The class's weak topics on one test (RULES.testClass), weakest first. */
export function classWeakTopics(test: Pick<TestRoomDoc, "questions" | "marksPerQuestion" | "negativeMarks" | "durationMinutes" | "closesAt">, attempts: AttemptRow[]) {
  return topicPerformance(test, attempts, RULES.testClass)
    .filter((t) => t.classified && t.questLevel === "weak")
    .sort((a, b) => (a.shown ?? 0) - (b.shown ?? 0))
    .slice(0, 8);
}

/** A piece of content was made: students who were waiting only for it are told their study plan is ready. */
export async function contentReady(db: Db, keys: string[]) {
  if (!keys.length) return 0;
  await db.collection(INSIGHTS).updateMany({ pending: { $in: keys } }, { $pullAll: { pending: keys }, $set: { made: true } } as never);
  return tellReady(db);
}

/** A piece couldn't be made (its last try failed): nobody waits for it any more. Those with other pieces ready are told; a plan where nothing could be made is never announced. */
export async function contentFailed(db: Db, keys: string[]) {
  if (!keys.length) return 0;
  await db.collection(INSIGHTS).updateMany({ pending: { $in: keys } }, { $pullAll: { pending: keys } } as never);
  return tellReady(db);
}

async function tellReady(db: Db) {
  const done = await db.collection<{ _id: string; testId: Types.ObjectId; studentId: Types.ObjectId; title: string }>(INSIGHTS)
    .find({ notify: true, notifiedAt: null, made: true, pending: { $size: 0 } }, { projection: { testId: 1, studentId: 1, title: 1 } })
    .limit(500)
    .toArray();
  let sent = 0;
  for (const doc of done) {
    const claimed = await db.collection(INSIGHTS).updateOne({ _id: doc._id as never, notifiedAt: null }, { $set: { notifiedAt: new Date() } });
    if (!claimed.modifiedCount) continue;
    await pushOnce(`study:${String(doc.testId)}:${String(doc.studentId)}`, [doc.studentId], {
      title: "Your study plan is ready",
      body: `Explanations for your weak topics in ${doc.title} are ready.`,
      data: { tab: "tests", kind: "test", testId: String(doc.testId) },
    });
    sent++;
  }
  return sent;
}

/** The student's weak topics from their latest test with insights, for the companion's plan (Phase 4). */
export async function latestTestFocus(db: Db, studentId: string): Promise<{ testId: string; title: string; cells: string[] } | null> {
  try {
    const doc = await db
      .collection<{ testId: Types.ObjectId; title: string; weakCells: string[] }>(INSIGHTS)
      .find({ studentId: new Types.ObjectId(studentId), "weakCells.0": { $exists: true } }, { projection: { testId: 1, title: 1, weakCells: 1 } })
      .sort({ releasedAt: -1, computedAt: -1 }) // by release: an older test prepared again later isn't the latest
      .limit(1)
      .next();
    return doc ? { testId: String(doc.testId), title: doc.title, cells: doc.weakCells } : null;
  } catch {
    return null;
  }
}

// ─── The teacher's view ──────────────────────────────────────────────────────

/** One explanation students of a test were given for a topic: how many, and its text once it is written. jobId opens it (GET /api/ai-learning/jobs/<jobId>); contentId is what feedback and Hide name. */
export interface StudentExplanation {
  jobId: string;
  level: string | null;
  mode: string;
  /** Students whose study plan for this test points at it. */
  students: number;
  status: Availability;
  contentId?: string;
}

/** What each student of a test is given to read, from their snapshots (nobody is named), by topic. */
export async function studentExplanations(db: Db, testId: Types.ObjectId, background: boolean) {
  const snapshots = await db.collection<{ topics?: { key: string; cell: string | null; level: string; explainLevel: string | null; mode: string }[] }>(INSIGHTS).find({ testId }, { projection: { topics: 1 } }).toArray();
  const wanted = new Map<string, Map<string, StudentExplanation>>(); // topic → job id → entry
  for (const snap of snapshots) {
    for (const t of snap.topics ?? []) {
      if (!t.cell || !(t.level === "weak" || t.level === "getting-there")) continue; // the topics that get an explanation
      const jobId = topicJobKey(t.cell, t.explainLevel, t.mode);
      const entries = wanted.get(t.key) ?? new Map<string, StudentExplanation>();
      const entry = entries.get(jobId) ?? { jobId, level: t.explainLevel, mode: t.mode, students: 0, status: background ? "preparing" : "on-request" };
      entry.students += 1;
      entries.set(jobId, entry);
      wanted.set(t.key, entries);
    }
  }
  const ready = await readyTopics(db, [...wanted.values()].flatMap((e) => [...e.keys()]));
  const out = new Map<string, StudentExplanation[]>();
  for (const [topic, entries] of wanted) {
    out.set(topic, [...entries.values()].map((e) => (ready.has(e.jobId) ? { ...e, status: "ready" as const, contentId: ready.get(e.jobId) } : e)).sort((x, y) => y.students - x.students));
  }
  return out;
}

/**
 * The class's topics from one test for its teachers: each topic's level for the class, how many
 * students are weak in it, and for weak topics the option counts and the re-teaching notes. No
 * student is named.
 */
export async function classInsights(db: Db, test: TestRoomDoc) {
  const attempts = await TestAttempt.find({ testId: test._id, tuitionId: test.tuitionId, submittedAt: { $ne: null } }).select(ATTEMPT_FIELDS).lean<AttemptRow[]>();
  const topics = topicPerformance(test, attempts, RULES.testClass).filter((t) => t.classified);
  const weakCount = new Map<string, number>();
  for (const a of attempts) {
    for (const t of topicPerformance(test, [a], RULES.test)) if (t.questLevel === "weak") weakCount.set(keyOf(t.subject, t.chapter, t.topic), (weakCount.get(keyOf(t.subject, t.chapter, t.topic)) ?? 0) + 1);
  }
  const model = aiModel();
  const background = await aiQueueReady();
  const testId = String(test._id);
  const indexesOf = (t: { subject: string; chapter: string; topic: string }) =>
    test.questions.map((q, i) => ({ q, i })).filter(({ q }) => keyOf(schoolSubjectOf((q.subject ?? "").trim()), (q.chapter ?? "").trim(), (q.topic ?? "").trim()) === keyOf(t.subject, t.chapter, t.topic)).map(({ i }) => i);
  const starting = background && (await ensureInsightsJob(db, testId));
  const explanations = model ? await studentExplanations(db, test._id, background) : new Map<string, StudentExplanation[]>();
  /** Notes not made yet are "preparing" only while their job is on its way, not once it failed or was never queued. */
  const notesStatus = async (t: { subject: string; chapter: string; topic: string }): Promise<Availability> => {
    if (!model) return "off";
    if (!background) return "on-request";
    if (starting) return "preparing";
    return ["missing", "failed", "completed", "unreachable"].includes((await jobInfo("ai", notesId(testId, t))).state) ? "on-request" : "preparing";
  };
  const out = [];
  // Ties go to the topic taught earlier (NCERT order).
  const standard = (test as InsightTest).standard;
  for (const t of topics.sort((a, b) => ORDER.indexOf(a.questLevel) - ORDER.indexOf(b.questLevel) || (a.shown ?? 0) - (b.shown ?? 0) || compareInSyllabus({ ...a, standard }, { ...b, standard }))) {
    const weak = t.questLevel === "weak";
    const notes = weak && model ? await findTeacherNotes(db, notesId(testId, t)) : null;
    out.push({
      subject: t.subject,
      chapter: t.chapter,
      topic: t.topic,
      label: t.label,
      level: t.questLevel,
      levelLabel: LEVEL_LABELS[t.questLevel],
      accuracy: t.accuracy,
      shown: t.shown,
      weakStudents: weakCount.get(keyOf(t.subject, t.chapter, t.topic)) ?? 0,
      questions: weak ? questionCounts(test, attempts, indexesOf(t)).map((c, k) => ({ ...c, index: indexesOf(t)[k] })) : [],
      notes: weak ? (notes ? { status: "ready" as const, ...notes } : { status: await notesStatus(t) }) : null,
      /** What students are given to read on this topic, from their study plans: the teacher opens (and can hide) the same text. */
      studentExplanations: explanations.get(keyOf(t.subject, t.chapter, t.topic)) ?? [],
    });
  }
  return { testId, title: test.title, students: attempts.length, ai: model ? (background ? "background" : "on-request") : "off", topics: out };
}
