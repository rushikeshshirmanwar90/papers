import { engine, safeAward, engagementSnapshot, type AwardInput, type AwardStudent, type EngagementField, type XpContext, type XpDecision } from "@/lib/engagement/award";
import { enqueueManyOr, type JobData } from "@/lib/infra/queues";
import { effectiveDifficulty } from "@/lib/difficulty/calibrate";
import { ENGAGEMENT, ENGAGEMENT_V2, difficultyName, difficultyOf, levelFactorOf } from "@/lib/engagement/config";
import { istDate } from "@/lib/engagement/time";
import PracticeAnswer from "@/models/PracticeAnswer";

// One hook per learning event. Each decides kind, key and XP and calls the
// engine through safeAward, so none of them can throw into answering,
// submitting or a test. Each returns the `engagement` field for the response
// (null when something failed).

const safely = async (work: () => Promise<EngagementField | null>) => {
  try {
    return await work();
  } catch (error) {
    console.error("[engagement] hook failed", error);
    return null;
  }
};

/** The student's previous answer to a practice question, read before it's overwritten. `undefined` if the read failed. */
export async function priorPractice(studentId: unknown, questionId: unknown): Promise<{ correct: boolean } | null | undefined> {
  try {
    return await PracticeAnswer.findOne({ studentId, questionId }).select("correct").lean<{ correct: boolean }>();
  } catch (error) {
    console.error("[engagement] reading the previous answer failed", error);
    return undefined;
  }
}

/**
 * A first try's XP. v1: right = 10 × difficulty (Easy 1, Medium 1.5, Hard 2), wrong = 2.
 * v2: right = Easy 10 · Medium 16 · Hard 24 times the level factor (Easy and Medium pay less at
 * higher levels, Hard always full); wrong = 2 · 3 · 4. A Medium/Hard answer within guessGapMs of
 * the previous answer earns at most the Easy amount.
 */
export function firstTryXp(difficulty: string | null | undefined, correct: boolean, context: XpContext): XpDecision {
  if (context.version === 1) return { xp: correct ? ENGAGEMENT.xp.practiceCorrect * difficultyOf(difficulty) : ENGAGEMENT.xp.practiceWrong };
  const d = difficultyName(difficulty);
  if (!correct) return { xp: ENGAGEMENT_V2.practice.wrong[d], breakdown: { difficulty: d, correct: false } };
  const levelFactor = levelFactorOf(context.level, d);
  const xp = Math.round(ENGAGEMENT_V2.practice.correct[d] * levelFactor);
  const guess = d !== "Easy" && context.msSinceLastAnswer !== null && context.msSinceLastAnswer < ENGAGEMENT_V2.guessGapMs;
  const easy = Math.round(ENGAGEMENT_V2.practice.correct.Easy * levelFactorOf(context.level, "Easy"));
  return {
    xp: guess ? Math.min(xp, easy) : xp,
    breakdown: { difficulty: d, correct: true, level: context.level, levelFactor, ...(guess ? { guessGuard: true } : {}) },
  };
}

/** A fixed mistake's XP. v1: 15. v2: Easy 10 · Medium 15 · Hard 20, never level-scaled. */
export function mistakeFixedXp(difficulty: string | null | undefined, context: XpContext): XpDecision {
  if (context.version === 1) return { xp: ENGAGEMENT.xp.mistakeFixed };
  const d = difficultyName(difficulty);
  return { xp: ENGAGEMENT_V2.mistakeFixed[d], breakdown: { difficulty: d } };
}

/**
 * POST /api/pyq/answer. First try ever: firstTryXp. A question whose last answer was wrong, now
 * right: mistakeFixedXp, once per question per IST day. Re-answering a question already answered
 * right earns nothing.
 */
export function practiceEngagement(
  student: AwardStudent,
  question: { _id: unknown; difficulty?: string | null; calibration?: { difficulty?: string; calibrated?: boolean } | null; subject?: string; chapter?: string; topic?: string },
  answer: { correct: boolean; prev: { correct: boolean } | null | undefined },
  at = new Date()
) {
  return safely(async () => {
    if (answer.prev === undefined) return null; // couldn't tell first try from a retry: award nothing
    const sid = String(student._id);
    const qid = String(question._id);
    const meta = { questionId: qid, subject: question.subject, chapter: question.chapter, topic: question.topic, difficulty: question.difficulty ?? null };
    // v2 pays by the calibrated difficulty when the question has one (lib/difficulty); v1 by the label.
    const difficultyFor = (context: XpContext) => (context.version === 2 ? effectiveDifficulty(question) : question.difficulty);
    const calibrated = (context: XpContext, decision: XpDecision): XpDecision =>
      context.version === 2 && question.calibration?.calibrated ? { ...decision, breakdown: { ...decision.breakdown, calibrated: true, label: question.difficulty ?? null } } : decision;
    if (!answer.prev) {
      const xp = (context: XpContext) => calibrated(context, firstTryXp(difficultyFor(context), answer.correct, context));
      return safeAward({
        student, kind: answer.correct ? "practice.correct" : "practice.wrong", key: `practice:${sid}:${qid}:first`, xp, meta, at,
        practice: true, counts: { question: true, correct: answer.correct },
      });
    }
    if (!answer.prev.correct && answer.correct) {
      return safeAward({
        student, kind: "mistake.fixed", key: `fix:${sid}:${qid}:${istDate(at)}`, xp: (context: XpContext) => calibrated(context, mistakeFixedXp(difficultyFor(context), context)), meta, at,
        practice: true, counts: { question: true, correct: true, fixed: true },
      });
    }
    return engagementSnapshot(student, at);
  });
}

/**
 * POST /api/self-assessments/[id]/submit, once per assessment. v1: 3 XP per attempted question,
 * at most 120. v2: Easy 2 · Medium 3 · Hard 4 per attempted question, at most 120.
 */
export function selfAssessmentEngagement(
  student: AwardStudent,
  assessment: { _id: unknown; submittedAt: Date | null; subject?: string; answers: { index?: number; selected: string | null }[]; questions?: { difficulty?: string | null }[] },
  at = new Date()
) {
  return safely(async () => {
    if (!assessment.submittedAt) return engagementSnapshot(student, at);
    // Each attempted answer with the question it belongs to (its index, else its place in the list).
    const attempted = assessment.answers.map((a, i) => ({ selected: a.selected, index: a.index ?? i })).filter((a) => a.selected !== null && a.selected !== undefined && a.selected !== "");
    if (!attempted.length) return engagementSnapshot(student, at);
    const xp = (context: XpContext): XpDecision => {
      if (context.version === 1) return { xp: Math.min(ENGAGEMENT.xp.selfMax, attempted.length * ENGAGEMENT.xp.selfPerQuestion) };
      const each = attempted.map((a) => ENGAGEMENT_V2.selfPerQuestion[difficultyName(assessment.questions?.[a.index]?.difficulty)]);
      return { xp: Math.min(ENGAGEMENT_V2.selfMax, each.reduce((sum, n) => sum + n, 0)), breakdown: { attempted: attempted.length } };
    };
    return safeAward({
      student, kind: "self.submitted", key: `self:${String(student._id)}:${String(assessment._id)}`, xp, at,
      meta: { assessmentId: String(assessment._id), subject: assessment.subject, attempted: attempted.length },
    });
  });
}

/** The fields of a finished test attempt the test award needs. */
export interface FinishedAttempt {
  testId: unknown;
  studentId: unknown;
  tuitionId: unknown;
  batchId?: unknown;
  startedAt: Date;
  submittedAt: Date | null;
}

/**
 * A finished assigned test (submitted, auto-submitted or teacher-finalized):
 * 80 XP for taking part, never based on marks. The IST day the student wrote it
 * (startedAt) counts as a streak day if that is still today. Never for an attempt
 * that isn't submitted (a paused attempt has no submittedAt).
 * Call only after the test lock has been released.
 */
export function testEngagement(attempt: FinishedAttempt, at = new Date()) {
  return safely(async () => {
    if (!attempt.submittedAt) return null;
    return safeAward(testAward(attempt, at));
  });
}

function testAward(attempt: FinishedAttempt, at: Date): AwardInput {
  const student: AwardStudent = { _id: String(attempt.studentId), tuitionId: String(attempt.tuitionId), batchId: attempt.batchId ? String(attempt.batchId) : null };
  return {
    student, kind: "test.submitted", key: `test:${String(attempt.studentId)}:${String(attempt.testId)}`, xp: ENGAGEMENT.xp.testSubmitted, at,
    streakDate: istDate(attempt.startedAt), meta: { testId: String(attempt.testId) },
  };
}

// The XP queue: where nobody reads the award (a test scored by its deadline,
// End Test, a results release), it is given in the worker instead of keeping
// the request (and, for 1,000 students, the teacher) waiting. One job per
// attempt, its id the XP key, so a job added twice awards once; the award
// itself is idempotent on the same key. `at` is kept, so the streak day is
// judged as it would have been in the request.

const xpJob = (attempt: FinishedAttempt, at: Date) => ({
  data: {
    attempt: {
      testId: String(attempt.testId), studentId: String(attempt.studentId), tuitionId: String(attempt.tuitionId),
      batchId: attempt.batchId ? String(attempt.batchId) : null, startedAt: attempt.startedAt.toISOString(), submittedAt: attempt.submittedAt!.toISOString(),
    },
    at: at.toISOString(),
  },
  opts: { jobId: `xp-test-${String(attempt.studentId)}-${String(attempt.testId)}` },
});

/** testEngagement for many finished attempts (End Test, results release), through the XP queue when it runs. Never throws. */
export async function testEngagements(attempts: FinishedAttempt[]) {
  const finished = attempts.filter((a) => a.submittedAt);
  const at = new Date();
  try {
    await enqueueManyOr("xp", "test", finished.map((a) => xpJob(a, at)), async () => {
      for (const attempt of finished) await testEngagement(attempt, at);
    });
  } catch (error) {
    console.error("[engagement] test XP failed", error);
  }
}

/** testEngagement where the response doesn't show it: queued when possible. Never throws. */
export const testEngagementLater = (attempt: FinishedAttempt) => testEngagements([attempt]);

export const XP_HANDLERS = {
  test: async ({ attempt, at }: JobData["xp"]["test"]) => {
    const finished = { ...attempt, startedAt: new Date(attempt.startedAt), submittedAt: new Date(attempt.submittedAt) };
    // engine.award, not safeAward: a failure throws, and the job is tried again.
    const out = await engine.award(testAward(finished, new Date(at)));
    return out.enabled ? { xp: out.xpAwarded, duplicate: out.duplicate } : { enabled: false };
  },
};
