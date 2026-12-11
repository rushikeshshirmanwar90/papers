import { engine, safeAward, engagementSnapshot, type AwardInput, type AwardStudent, type EngagementField } from "@/lib/engagement/award";
import { enqueueManyOr, type JobData } from "@/lib/infra/queues";
import { ENGAGEMENT, difficultyOf } from "@/lib/engagement/config";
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
 * POST /api/pyq/answer. First try ever: right = 10 × difficulty, wrong = 2.
 * A question whose last answer was wrong, now right: 15, once per question per IST day.
 * Re-answering a question already answered right earns nothing.
 */
export function practiceEngagement(
  student: AwardStudent,
  question: { _id: unknown; difficulty?: string | null; subject?: string; chapter?: string; topic?: string },
  answer: { correct: boolean; prev: { correct: boolean } | null | undefined },
  at = new Date()
) {
  return safely(async () => {
    if (answer.prev === undefined) return null; // couldn't tell first try from a retry: award nothing
    const sid = String(student._id);
    const qid = String(question._id);
    const meta = { questionId: qid, subject: question.subject, chapter: question.chapter, topic: question.topic, difficulty: question.difficulty ?? null };
    if (!answer.prev) {
      const xp = answer.correct ? ENGAGEMENT.xp.practiceCorrect * difficultyOf(question.difficulty) : ENGAGEMENT.xp.practiceWrong;
      return safeAward({
        student, kind: answer.correct ? "practice.correct" : "practice.wrong", key: `practice:${sid}:${qid}:first`, xp, meta, at,
        practice: true, counts: { question: true, correct: answer.correct },
      });
    }
    if (!answer.prev.correct && answer.correct) {
      return safeAward({
        student, kind: "mistake.fixed", key: `fix:${sid}:${qid}:${istDate(at)}`, xp: ENGAGEMENT.xp.mistakeFixed, meta, at,
        practice: true, counts: { question: true, correct: true, fixed: true },
      });
    }
    return engagementSnapshot(student, at);
  });
}

/** POST /api/self-assessments/[id]/submit: 3 XP per attempted question, at most 120, once per assessment. */
export function selfAssessmentEngagement(
  student: AwardStudent,
  assessment: { _id: unknown; submittedAt: Date | null; subject?: string; answers: { selected: string | null }[] },
  at = new Date()
) {
  return safely(async () => {
    if (!assessment.submittedAt) return engagementSnapshot(student, at);
    const attempted = assessment.answers.filter((a) => a.selected !== null && a.selected !== undefined && a.selected !== "").length;
    const xp = Math.min(ENGAGEMENT.xp.selfMax, attempted * ENGAGEMENT.xp.selfPerQuestion);
    if (xp <= 0) return engagementSnapshot(student, at);
    return safeAward({
      student, kind: "self.submitted", key: `self:${String(student._id)}:${String(assessment._id)}`, xp, at,
      meta: { assessmentId: String(assessment._id), subject: assessment.subject, attempted },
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
