import type { Db } from "mongodb";
import { Types } from "mongoose";
import { HttpError } from "@/lib/http";
import { EXPLANATIONS, TOPIC_INDEX } from "@/lib/ai-learning/explanation-store";
import { QUESTIONS } from "./question-explain";
import { PRIORITY, queueQuestion, queueTeacher, queueTopic } from "./queue";
import { TEACHER_NOTES } from "./teacher-notes";

// The quality loop (Quest AI plan Phase 6, D7): students and teachers say whether an
// explanation helped, teachers hide a bad one (it is replaced), and a weekly report shows
// what to fix. Every AI text already carries its notice; this is how a wrong one gets out.

export const FEEDBACK = "ai_feedback";
export const HIDDEN_LOG = "ai_hidden_content";
export const KINDS = ["topic", "question", "teacher"] as const;
export const REASONS = ["wrong", "confusing", "too-long", "too-basic", "off-topic", "other"] as const;
type Kind = (typeof KINDS)[number];
/** Explanations are shared by every tuition, so one Hide changes what all of them read: a person may hide this many a day. */
export const HIDES_PER_DAY = 20;

const COLLECTION: Record<Kind, string> = { topic: EXPLANATIONS, question: QUESTIONS, teacher: TEACHER_NOTES };

/**
 * Hides a piece everywhere and queues its replacement. A topic explanation is remade for the
 * topic, level and mode it was stored for; a question's when the teacher hid it from a test
 * (body testId and index), otherwise the next time a student opens it; teacher notes for their test.
 */
export async function hideContent(db: Db, kind: Kind, id: string, by: { userId: string; tuitionId: string; reason: string | null; testId?: string; index?: number }) {
  const doc = await db.collection<{ _id: string; cell?: string | null; level?: string | null; mode?: string; testId?: string; subject?: string; chapter?: string; topic?: string; hiddenAt?: Date | null }>(COLLECTION[kind]).findOne({ _id: id });
  if (!doc) throw new HttpError(404, "This explanation was not found.");
  const today = await db.collection(HIDDEN_LOG).countDocuments({ userId: by.userId, at: { $gte: new Date(Date.now() - 86_400_000) } });
  if (today >= HIDES_PER_DAY) throw new HttpError(429, `You can hide ${HIDES_PER_DAY} explanations a day. Hiding one writes a new one for every tuition, so please keep it for the ones that are wrong.`);
  if (kind === "teacher") {
    // Notes belong to one test: only its own tuition may hide them.
    const room = doc.testId && Types.ObjectId.isValid(doc.testId) ? await db.collection("testrooms").findOne({ _id: new Types.ObjectId(doc.testId), tuitionId: new Types.ObjectId(by.tuitionId) }, { projection: { _id: 1 } }) : null;
    if (!room) throw new HttpError(404, "This explanation was not found.");
  }
  await db.collection(COLLECTION[kind]).updateOne({ _id: id as never }, { $set: { hiddenAt: new Date(), hiddenBy: by.userId } });
  await db.collection(HIDDEN_LOG).insertOne({ kind, contentId: id, userId: by.userId, tuitionId: by.tuitionId, reason: by.reason, at: new Date() });
  let requeued = false;
  if (kind === "topic") {
    await db.collection(TOPIC_INDEX).deleteMany({ contentId: id });
    if (doc.cell && doc.mode) requeued = (await queueTopic({ cell: doc.cell, level: doc.level ?? null, mode: doc.mode }, PRIORITY.testTopic, true)).queued;
  } else if (kind === "question") {
    if (by.testId && Number.isInteger(by.index)) requeued = (await queueQuestion(id, { testId: by.testId, index: by.index! }, PRIORITY.question, true)).queued;
  } else if (doc.testId && doc.subject !== undefined) {
    requeued = (await queueTeacher(id, { testId: doc.testId, subject: doc.subject, chapter: doc.chapter ?? "", topic: doc.topic ?? "" }, true)).queued;
  }
  return { hidden: true, requeued };
}

/** The weekly quality report: helpful share by kind, what teachers hid, and the least helpful topics. */
export async function qualityReport(db: Db, since = new Date(Date.now() - 7 * 86_400_000)) {
  const votes = await db.collection<{ contentId: string; kind: Kind; helpful: boolean; reason: string | null }>(FEEDBACK).find({ at: { $gte: since } }).toArray();
  const byKind = Object.fromEntries(
    KINDS.map((k) => {
      const mine = votes.filter((v) => v.kind === k);
      const helpful = mine.filter((v) => v.helpful).length;
      return [k, { votes: mine.length, helpful, helpfulPercent: mine.length ? Math.round((helpful / mine.length) * 100) : null }];
    })
  );
  const reasons: Record<string, number> = {};
  for (const v of votes) if (!v.helpful && v.reason) reasons[v.reason] = (reasons[v.reason] ?? 0) + 1;
  const hidden = await db.collection(HIDDEN_LOG).countDocuments({ at: { $gte: since } });
  // Topic explanations with at least 3 votes, least helpful first.
  const perContent = new Map<string, { votes: number; helpful: number }>();
  for (const v of votes.filter((x) => x.kind === "topic")) {
    const e = perContent.get(v.contentId) ?? { votes: 0, helpful: 0 };
    e.votes++;
    if (v.helpful) e.helpful++;
    perContent.set(v.contentId, e);
  }
  const rated = [...perContent].filter(([, e]) => e.votes >= 3).sort((a, b) => a[1].helpful / a[1].votes - b[1].helpful / b[1].votes).slice(0, 10);
  const docs = await db.collection<{ _id: string; area?: { subject: string; chapter: string; topic: string }; mode?: string; level?: string | null }>(EXPLANATIONS).find({ _id: { $in: rated.map(([id]) => id) } }, { projection: { area: 1, mode: 1, level: 1 } }).toArray();
  const worst = rated.map(([id, e]) => {
    const d = docs.find((x) => x._id === id);
    return { contentId: id, topic: d?.area ? `${d.area.subject} › ${d.area.chapter} › ${d.area.topic}` : "(removed)", mode: d?.mode ?? null, level: d?.level ?? null, helpfulPercent: Math.round((e.helpful / e.votes) * 100), votes: e.votes };
  });
  return { since: since.toISOString(), votes: votes.length, byKind, notHelpfulReasons: reasons, hidden, worstTopics: worst };
}
