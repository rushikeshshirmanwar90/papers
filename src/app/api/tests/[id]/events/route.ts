import { requireTestAccess } from '@/lib/test-access';
import { requireUser } from "@/lib/auth";
import { attemptOut, currentAttempt, questionsFor, recordEvent, resultsReleased } from "@/lib/attempts";
import { HttpError, readJson, route } from "@/lib/http";
import { testFor } from "@/lib/tests";
import { assertActiveClient, recordIntegrity } from "@/lib/web-exam";

export const dynamic = "force-dynamic";

/**
 * Something happened during the test:
 * - the phone reports the app was away: { type: "away", awayMs, answers?: [{ index, selected }] }.
 *   Away longer than the limit ends the attempt.
 * - the web exam page reports a proctoring signal: { type: "session", tab } when it opens, or
 *   { type: "tab_switch" | "focus_lost" | "fullscreen_exit" | "paste" | "copy" | "context_menu" |
 *   "devtools" | "print", detail?, tab?, resumeVersion? } (see src/lib/web-exam.ts). Too many
 *   violations pause the attempt for a teacher decision.
 * Returns the attempt as it now stands (already submitted attempts are returned unchanged).
 */
export const POST = route<{ params: { id: string } }>(async (req, { params }) => {
  const session = await requireUser(req, "student");
  const { test } = await testFor(session, params.id);
  await requireTestAccess(test, session);
  const attempt = await currentAttempt(test, session);
  if (!attempt) throw new HttpError(400, "Start the test first.");
  const body = await readJson(req);
  if (body.type === "away") {
    const done = await recordEvent(test, attempt, body);
    return { attempt: await attemptOut(test, done), questions: questionsFor(test, (await resultsReleased(test))) };
  }
  assertActiveClient(attempt, req);
  const done = await recordIntegrity(test, attempt, req, body);
  return { attempt: await attemptOut(test, done), ...(done.submittedAt ? { questions: questionsFor(test, await resultsReleased(test)) } : {}) };
});
