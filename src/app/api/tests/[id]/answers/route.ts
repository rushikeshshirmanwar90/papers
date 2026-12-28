import { requireMember } from "@/lib/auth";
import { currentAttempt, saveAnswers } from "@/lib/attempts";
import { HttpError, readJson, route } from "@/lib/http";
import { mustBeAllowed, testFor } from "@/lib/tests";
import { assertActiveClient } from "@/lib/web-exam";

export const dynamic = "force-dynamic";

/** Saves answers as the student goes: { answers: [{ index, selected }] }. */
export const PUT = route<{ params: { id: string } }>(async (req, { params }) => {
  const session = await requireMember(req, "student");
  // Answers are checked against the room's questions under the lock; this copy needs none.
  const { test, access, attempt: known } = await testFor(session, params.id, undefined, { exam: true });
  mustBeAllowed(access);
  const attempt = await currentAttempt(test, session, known);
  if (!attempt) throw new HttpError(400, "Start the test first.");
  // A web exam tab another tab or device took over can't write.
  assertActiveClient(attempt, req);
  const body = await readJson(req);
  return saveAnswers(test, attempt, body.answers, body.resumeVersion);
});
