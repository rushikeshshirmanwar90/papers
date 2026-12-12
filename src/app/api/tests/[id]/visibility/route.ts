import { requireMember } from '@/lib/auth';
import { reportVisibility } from '@/lib/attempt-visibility';
import { attemptOut, questionsFor, resultsReleased } from '@/lib/attempts';
import { testEngagementLater } from '@/lib/engagement/rules';
import { readJson, route } from '@/lib/http';
import { mustBeAllowed, testFor, withQuestions } from '@/lib/tests';

export const dynamic = 'force-dynamic';
export const POST = route<{ params: { id: string } }>(async (req, { params }) => {
  const actor = await requireMember(req, 'student');
  // Every student, every few seconds: the room without its questions.
  const { test, access } = await testFor(actor, params.id, undefined, { exam: true, withAttempt: false });
  mustBeAllowed(access);
  const attempt = await reportVisibility(test, actor.user._id, await readJson(req));
  // A report after the student's time ran out finishes the attempt: participation XP after the lock (idempotent, never throws).
  if (attempt.submittedAt) await testEngagementLater(attempt);
  return { attempt: await attemptOut(test, attempt), ...(attempt.submittedAt ? { questions: questionsFor(await withQuestions(test), await resultsReleased(test)) } : {}) };
});
