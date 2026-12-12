import { requireMember } from '@/lib/auth';
import { attemptOut, currentAttempt, questionsFor, resultsReleased } from '@/lib/attempts';
import { route } from '@/lib/http';
import { forgetUnreleased, type ReleaseDecisions } from '@/lib/test-completion';
import { mustBeAllowed, testFor, withQuestions } from '@/lib/tests';

export const dynamic = 'force-dynamic';
/** No question payload, scoring analytics, or client-controlled resumption. */
export const GET = route<{ params: { id: string } }>(async (req, { params }) => {
  const actor = await requireMember(req, 'student');
  const decisions: ReleaseDecisions = new Map();
  // Polled every few seconds by every student: the room without its questions.
  const { test, access, attempt: known } = await testFor(actor, params.id, decisions, { exam: true });
  mustBeAllowed(access);
  const attempt = await currentAttempt(test, actor, known);
  // currentAttempt may have just scored this attempt, so a "not yet" from testFor is decided again;
  // a release is permanent and is reused. The two checks below then share one decision.
  await forgetUnreleased(decisions);
  return {
    attempt: await attemptOut(test, attempt, decisions),
    // Running polls stay small. A terminal response carries the same guarded
    // review questions as submit, so auto-expiry can open the existing review.
    ...(attempt?.submittedAt ? { questions: questionsFor(await withQuestions(test), await resultsReleased(test, decisions)) } : {}),
  };
});
