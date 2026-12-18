import type { Db } from "mongodb";
import { infra } from "@/lib/infra/config";
import { hasWorkerFor } from "@/lib/infra/presence";
import { clearFinished, enqueue, jobInfo, type Enqueued } from "@/lib/infra/queues";
import { queueRedis } from "@/lib/infra/redis";
import { PROMPT_VERSION } from "@/lib/ai-learning/explain";
import { EXPLANATIONS, TOPIC_INDEX, topicKey } from "@/lib/ai-learning/explanation-store";
import { QUESTIONS } from "./question-explain";

// Adding Quest AI work to the ai queue (plan §5.2, §5.3). Lower priority numbers run first:
//   1     a student is waiting on screen
//   1xxx  weak-topic explanations of a test just released, more weak students first
//   2xxx  mistake explanations, more students wrong first
//   3000  teacher notes
//   4000  night-time pre-generation of the syllabus

export const PRIORITY = { live: 1, testTopic: 1000, question: 2000, teacher: 3000, background: 4000 } as const;

/** Within a band, the more students it helps the sooner it runs. */
export const priorityFor = (band: number, students: number) => band + Math.max(0, 999 - Math.min(999, students));

export const aiModel = () => process.env.AI_LEARNING_OLLAMA_MODEL || null;

/** The key (and job id) of a topic explanation: the same one explain() records when it stores one. */
export const topicJobKey = (cell: string, level: string | null, mode: string) => topicKey({ cell, level, mode, model: aiModel() ?? "", promptVersion: PROMPT_VERSION });

/** Whether background generation can happen now: a model, the queues, and a worker running the ai queue. */
export async function aiQueueReady() {
  return !!aiModel() && infra.queues.enabled && (await hasWorkerFor(queueRedis(), "ai"));
}

// Callers queue only what isn't stored. A job of the same id that already ended (it failed, or a
// teacher hid what it made) is kept a day by the queue and would swallow the new one: cleared first.
// A remake after a hide (force) keeps the same id, so whoever opens it meanwhile waits for that job.

export async function queueTopic(item: { cell: string; level: string | null; mode: string }, priority: number, force = false): Promise<Enqueued> {
  const key = topicJobKey(item.cell, item.level, item.mode);
  await clearFinished("ai", key);
  return enqueue("ai", "topic", { ...item, force }, { jobId: key, priority });
}

export async function queueQuestion(key: string, item: { testId: string; index: number }, priority: number, force = false): Promise<Enqueued> {
  await clearFinished("ai", key);
  return enqueue("ai", "question", { ...item, force }, { jobId: key, priority });
}

export async function queueTeacher(id: string, item: { testId: string; subject: string; chapter: string; topic: string }, force = false): Promise<Enqueued> {
  await clearFinished("ai", id);
  return enqueue("ai", "teacher", { ...item, force }, { jobId: id, priority: PRIORITY.teacher });
}

/** Which topic keys already have a stored explanation, with its content id. */
export async function readyTopics(db: Db, keys: string[]): Promise<Map<string, string>> {
  if (!keys.length) return new Map();
  try {
    const rows = await db.collection<{ _id: string; contentId: string }>(TOPIC_INDEX).find({ _id: { $in: keys } }, { projection: { contentId: 1 }, maxTimeMS: 3000 }).toArray();
    if (!rows.length) return new Map();
    // A pointer to an explanation a teacher has since hidden doesn't count.
    const live = new Set((await db.collection<{ _id: string }>(EXPLANATIONS).find({ _id: { $in: rows.map((r) => r.contentId) }, hiddenAt: null }, { projection: { _id: 1 } }).toArray()).map((d) => d._id));
    return new Map(rows.filter((r) => live.has(r.contentId)).map((r) => [r._id, r.contentId]));
  } catch {
    return new Map();
  }
}

export type ContentStatus =
  | { status: "ready"; contentId: string; explanation: unknown }
  | { status: "preparing"; jobId: string; position: number | null }
  | { status: "failed" | "missing" | "unreachable" };

/**
 * What a student polling a job sees. The store is read first: a finished job may already be
 * removed, and its explanation outlives it (a topic job's id is its topic key, a question job's
 * its question key).
 */
export async function contentStatus(db: Db, id: string): Promise<ContentStatus> {
  const base = id.replace(/-r\d+$/, "");
  const indexed = await db.collection<{ _id: string; contentId: string }>(TOPIC_INDEX).findOne({ _id: base }).catch(() => null);
  if (indexed) {
    const doc = await db.collection<{ _id: string; value: unknown }>(EXPLANATIONS).findOne({ _id: indexed.contentId, hiddenAt: null }).catch(() => null);
    if (doc?.value) return { status: "ready", contentId: indexed.contentId, explanation: { ...(doc.value as object), contentId: indexed.contentId } };
  }
  const question = await db.collection<{ _id: string; value: unknown; byOption: unknown }>(QUESTIONS).findOne({ _id: base, hiddenAt: null }).catch(() => null);
  if (question?.value) return { status: "ready", contentId: base, explanation: { ...(question.value as object), contentId: base, byOption: question.byOption } };
  const info = await jobInfo("ai", id);
  if (info.state === "failed") return { status: "failed" };
  if (info.state === "missing" || info.state === "unreachable") return { status: info.state };
  if (info.state === "completed") return { status: "missing" }; // finished, but its result was hidden or not kept
  return { status: "preparing", jobId: id, position: info.position ?? null };
}
