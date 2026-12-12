import { releasedOnly } from "@/lib/test-completion";
import type { Types } from "mongoose";
import PracticeAnswer from "@/models/PracticeAnswer";
import TestAttempt from "@/models/TestAttempt";
import TestRoom from "@/models/TestRoom";
import { RULES, classify, legacyLevel, type Evidence, type QuestLevel, type Rule } from "@/lib/quest-ai/classify";

// How well students understand each topic, from every answer they've given:
// submitted (released) tests and practice, self assessments included (they are
// saved as practice too). The level comes from the shared rule
// (quest-ai/classify.ts): "Overall" by default, so the roadmap, the teacher's
// analysis and AI Learning agree. Skipped questions of a test count as not yet
// shown; accuracy is still right out of answered.

export { STRONG_FROM, WEAK_BELOW } from "@/lib/quest-ai/classify";

/** Questions a topic needs before it's called strong or weak, overall. */
export const MIN_ANSWERS = RULES.overall.minAnswers;

export type Level = "strong" | "average" | "weak" | "not-enough";

export interface TopicStat {
  subject: string;
  chapter: string;
  topic: string;
  answered: number;
  correct: number;
  accuracy: number;
  level: Level;
  /** Questions put to the student, answered or skipped. */
  asked: number;
  /** Distinct questions among them. */
  questions: number;
  /** Tests and practice days they came from. */
  sessions: number;
  /** Right out of asked, in whole %: what decides the level. */
  shown: number;
  questLevel: QuestLevel;
}

/** A level from counts. Without the distinct-question and session counts only the number asked is checked. */
export function levelOf(evidence: Evidence | number, correct?: number, rule: Rule = RULES.overall): Level {
  const e = typeof evidence === "number" ? { answered: evidence, correct: correct ?? 0 } : evidence;
  return legacyLevel(classify(e, rule).level);
}

const finish = (t: Entry, rule: Rule): TopicStat => {
  const rated = classify({ answered: t.answered, correct: t.correct, asked: t.asked, questions: t.questionIds.size || t.questionCount, sessions: t.sessionIds.size || t.sessionCount }, rule);
  return {
    subject: t.subject,
    chapter: t.chapter,
    topic: t.topic,
    answered: t.answered,
    correct: t.correct,
    accuracy: t.answered ? Math.round((t.correct / t.answered) * 100) : 0,
    asked: t.asked,
    questions: t.questionIds.size || t.questionCount,
    sessions: t.sessionIds.size || t.sessionCount,
    shown: t.asked ? Math.round((t.correct / t.asked) * 100) : 0,
    questLevel: rated.level,
    level: legacyLevel(rated.level),
  };
};

type Entry = { subject: string; chapter: string; topic: string; answered: number; correct: number; asked: number; questionIds: Set<string>; sessionIds: Set<string>; questionCount: number; sessionCount: number };
type Tally = Map<string, Entry>;

const entry = (subject: string, chapter: string, topic: string): Entry => ({ subject, chapter, topic, answered: 0, correct: 0, asked: 0, questionIds: new Set(), sessionIds: new Set(), questionCount: 0, sessionCount: 0 });

/** correct: true/false for an answer, null for a question skipped (still asked). */
function add(tally: Tally, bankSubject: string, chapter: string, topic: string, correct: boolean | null, questionId: string, sessionId: string) {
  if (!chapter) return;
  const subject = schoolSubjectOf(bankSubject);
  const key = `${subject}|${chapter.toLowerCase()}|${topic.toLowerCase()}`;
  const e = tally.get(key) ?? entry(subject, chapter, topic);
  e.asked += 1;
  e.questionIds.add(questionId);
  e.sessionIds.add(sessionId);
  if (correct !== null) {
    e.answered += 1;
    if (correct) e.correct += 1;
  }
  tally.set(key, e);
}

const day = (at: Date | string | undefined) => (at ? new Date(at).toISOString().slice(0, 10) : "unknown");

/**
 * Each student's accuracy and level per topic. With testIds, only those tests count
 * (and no practice), e.g. for one test's analysis; pass `rule` for that view
 * (RULES.testClass). `decisions` shares the request's release decisions (see releasedOnly).
 */
export async function topicStatsByStudent(
  studentIds: Types.ObjectId[],
  { testIds, includePractice = true, decisions, rule = RULES.overall }: { testIds?: Types.ObjectId[]; includePractice?: boolean; decisions?: Map<string, Promise<boolean>>; rule?: Rule } = {}
): Promise<Map<string, TopicStat[]>> {
  const attempts = await TestAttempt.find({
    studentId: { $in: studentIds },
    submittedAt: { $ne: null },
    ...(testIds ? { testId: { $in: testIds } } : {}),
  })
    .select("studentId testId answers")
    .lean<{ studentId: Types.ObjectId; testId: Types.ObjectId; answers: { index: number; correct: boolean | null }[] }[]>();

  type Q = { subject: string; chapter: string; topic: string; correctAnswer?: string; sourceId?: Types.ObjectId | null };
  const tests = await releasedOnly(await TestRoom.find({ closesAt: { $lte: new Date() }, _id: { $in: [...new Set(attempts.map((a) => String(a.testId)))] } })
    .select("questions.subject questions.chapter questions.topic questions.correctAnswer questions.sourceId resultsReleasedAt")
    .lean<{ _id: Types.ObjectId; questions: Q[]; resultsReleasedAt?: Date | null }[]>(), decisions);
  const questionsOf = new Map(tests.map((t) => [String(t._id), t.questions]));

  const tallies = new Map<string, Tally>();
  const tallyOf = (id: Types.ObjectId) => {
    const key = String(id);
    if (!tallies.has(key)) tallies.set(key, new Map());
    return tallies.get(key)!;
  };

  for (const attempt of attempts) {
    const questions = questionsOf.get(String(attempt.testId));
    if (!questions) continue;
    const answers = new Map(attempt.answers.map((a) => [a.index, a]));
    questions.forEach((q, index) => {
      const answer = answers.get(index);
      const marked = answer?.correct === true || answer?.correct === false;
      // A skipped question counts as asked; one without an answer key can't be got right, so it doesn't.
      if (!marked && !(q.correctAnswer ?? "").trim()) return;
      const questionId = q.sourceId ? String(q.sourceId) : `${String(attempt.testId)}:${index}`;
      add(tallyOf(attempt.studentId), q.subject, q.chapter, q.topic, marked ? answer!.correct! : null, questionId, `test:${String(attempt.testId)}`);
    });
  }

  if (includePractice && !testIds) {
    const practice = await PracticeAnswer.find({ studentId: { $in: studentIds } })
      .select("studentId questionId subject chapter topic correct answeredAt")
      .lean<{ studentId: Types.ObjectId; questionId: Types.ObjectId; subject: string; chapter: string; topic: string; correct: boolean; answeredAt?: Date }[]>();
    // Practice keeps each question's latest answer; a day of practice is one session.
    for (const p of practice) add(tallyOf(p.studentId), p.subject, p.chapter, p.topic, p.correct, String(p.questionId), `practice:${day(p.answeredAt)}`);
  }

  const result = new Map<string, TopicStat[]>();
  for (const id of studentIds) {
    const tally = tallies.get(String(id)) ?? new Map();
    result.set(String(id), [...tally.values()].map((t) => finish(t, rule)));
  }
  return result;
}

/** Adds stats up, keyed by `keyOf`. Distinct questions add up; sessions are the most any part had (they overlap). */
function addUp(stats: TopicStat[], keyOf: (s: TopicStat) => string, make: (s: TopicStat) => Entry, rule: Rule): TopicStat[] {
  const tally: Tally = new Map();
  for (const s of stats) {
    const key = keyOf(s);
    const e = tally.get(key) ?? make(s);
    e.answered += s.answered;
    e.correct += s.correct;
    e.asked += s.asked ?? s.answered;
    e.questionCount += s.questions ?? s.answered;
    e.sessionCount = Math.max(e.sessionCount, s.sessions ?? 0);
    tally.set(key, e);
  }
  return [...tally.values()].map((t) => finish(t, rule));
}

/** Adds topics up to their chapters (and across students when given several lists). */
export function byChapter(stats: TopicStat[], rule: Rule = RULES.overall): TopicStat[] {
  return addUp(stats, (s) => `${s.subject}|${s.chapter.toLowerCase()}`, (s) => entry(s.subject, s.chapter, ""), rule);
}

/** Topics added up across several students, e.g. a batch's understanding. */
export function combine(lists: TopicStat[][], rule: Rule = RULES.overall): TopicStat[] {
  return addUp(lists.flat(), (s) => `${s.subject}|${s.chapter.toLowerCase()}|${s.topic.toLowerCase()}`, (s) => entry(s.subject, s.chapter, s.topic), rule);
}

/** Bank subjects (Botany, Zoology) under the school subject the app shows. */
export function schoolSubjectOf(subject: string): string {
  return subject === "Botany" || subject === "Zoology" ? "Biology" : subject;
}
