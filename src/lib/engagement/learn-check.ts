import { engagementSettings, safeAward, type AwardStudent, type EngagementField } from "@/lib/engagement/award";
import { ENGAGEMENT_V2 } from "@/lib/engagement/config";
import { istDate } from "@/lib/engagement/time";
import LearnCheck, { type LearnCheckDoc } from "@/models/LearnCheck";

// "Learn & check" (XP_LEVELS_LEADERBOARD_PLAN.md §6): reading earns nothing by itself; after a
// student opens a topic's explanation, answering check questions of that topic earns the normal
// practice XP, and the third distinct check answer that IST day earns a one-off bonus (rules v2).
// Right or wrong doesn't matter: it rewards checking, not marks. Never throws into answering.

const norm = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** The chapter and topic of a Learn page node id (JSON [version, subject, class, chapter, topic, subtopic]); null if it isn't one. */
export function nodeOfCell(cell: string): { chapter: string; topic: string } | null {
  try {
    const parts = JSON.parse(cell);
    if (!Array.isArray(parts) || parts.length !== 6 || typeof parts[3] !== "string" || typeof parts[4] !== "string" || !parts[3]) return null;
    return { chapter: parts[3], topic: parts[4] };
  } catch {
    return null;
  }
}

/** The explanation of `cell` was shown to the student: today's check can start. */
export async function markLearnOpened(student: AwardStudent, cell: string, at = new Date()) {
  const node = nodeOfCell(cell);
  if (!node) return;
  try {
    await LearnCheck.updateOne(
      { studentId: String(student._id), cell, date: istDate(at) },
      { $setOnInsert: { tuitionId: String(student.tuitionId), chapter: node.chapter, topic: node.topic, openedAt: at, answered: [], completedAt: null } },
      { upsert: true }
    );
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000) console.error("[engagement] learn check open failed", error);
  }
}

export interface LearnCheckProgress {
  answered: number;
  needed: number;
  done: boolean;
  /** The bonus award, the moment the check completes (null otherwise, or when v1 rules give none). */
  engagement: EngagementField | null;
}

/**
 * A practice answer sent from a Learn page's check. Counts only when the student opened that
 * topic's explanation today and the question is of that topic. null when it doesn't count.
 */
export async function learnCheckAnswer(student: AwardStudent, cell: string, question: { _id: unknown; chapter?: string; topic?: string }, at = new Date()): Promise<LearnCheckProgress | null> {
  try {
    const date = istDate(at);
    const needed = ENGAGEMENT_V2.learnCheckQuestions;
    const check = await LearnCheck.findOne({ studentId: String(student._id), cell, date }).lean<LearnCheckDoc>();
    if (!check) return null;
    if (norm(check.chapter) !== norm(question.chapter) || norm(check.topic) !== norm(question.topic)) return null;
    const qid = String(question._id);
    const updated =
      (await LearnCheck.findOneAndUpdate(
        { _id: check._id, completedAt: null, answered: { $ne: qid }, [`answered.${needed - 1}`]: { $exists: false } },
        { $push: { answered: qid } },
        { returnDocument: "after" }
      ).lean<LearnCheckDoc>()) ?? check;
    const answered = Math.min(needed, updated.answered.length);
    if (answered < needed || updated.completedAt) return { answered, needed, done: answered >= needed, engagement: null };
    // Only the request that completes it gives the bonus.
    const flipped = await LearnCheck.findOneAndUpdate({ _id: check._id, completedAt: null }, { $set: { completedAt: at } });
    if (!flipped) return { answered, needed, done: true, engagement: null };
    const { version } = await engagementSettings(student.tuitionId);
    const engagement =
      version === 2
        ? await safeAward({ student, kind: "learn.check", key: `learn:${String(student._id)}:${cell}:${date}`, xp: ENGAGEMENT_V2.learnCheckBonus, meta: { cell }, at })
        : null;
    return { answered, needed, done: true, engagement };
  } catch (error) {
    console.error("[engagement] learn check failed", error);
    return null;
  }
}
