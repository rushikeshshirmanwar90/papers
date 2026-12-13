import { requireUser } from "@/lib/auth";
import { HttpError, route } from "@/lib/http";
import { resultsReleased } from "@/lib/attempts";
import { testFor } from "@/lib/tests";
import { reportBrief } from "@/lib/topic-briefs";
import TestAttempt from "@/models/TestAttempt";

export const dynamic = "force-dynamic";

/** A student reports a brief of their test as wrong or unclear: only one who submitted it, once its results are out. */
export const POST = route<{ params: { id: string; briefId: string } }>(async (req, { params }) => {
  const session = await requireUser(req, "student");
  const { test } = await testFor(session, params.id);
  const submitted = await TestAttempt.exists({ testId: test._id, studentId: session.user._id, submittedAt: { $ne: null } });
  if (!submitted || !(await resultsReleased(test))) throw new HttpError(404, "This topic note was not found.");
  return reportBrief(test, params.briefId, session.user._id);
});
