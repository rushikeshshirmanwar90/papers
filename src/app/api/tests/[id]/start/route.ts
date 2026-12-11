import { requireMember } from "@/lib/auth";
import { attemptOut, questionsFor, resultsReleased, startAttempt } from "@/lib/attempts";
import { readJson, route } from "@/lib/http";
import { scheduleDeadline } from "@/lib/test-jobs";
import { testFor, withCachedQuestions } from "@/lib/tests";

export const dynamic = "force-dynamic";

/** A student starts the test (or carries on with it): their clock starts now. */
export const POST = route<{ params: { id: string } }>(async (req, { params }) => {
  const session = await requireMember(req, "student");
  // The room without its questions or other students' roster rows: the start rush is every student at once.
  const { test } = await testFor(session, params.id, undefined, { exam: true, withAttempt: false });
  const body = await readJson(req).catch(() => ({} as Record<string, unknown>));
  const attempt = await startAttempt(test, session, body.visibility === true, body.answerVersions === true);
  // Submitted at its deadline by the worker even if the app is gone (kept if already set).
  await scheduleDeadline(test, attempt);
  return { attempt: await attemptOut(test, attempt), questions: questionsFor(await withCachedQuestions(test), (await resultsReleased(test))) };
});
