import mongoose, { type Types } from "mongoose";
import { resultsReleased } from "@/lib/attempts";
import { requireUser } from "@/lib/auth";
import { HttpError, route } from "@/lib/http";
import { classInsights, studentInsights } from "@/lib/quest-ai/test-insights";
import type { AttemptRow } from "@/lib/test-results";
import { testFor } from "@/lib/tests";
import TestAttempt from "@/models/TestAttempt";

export const dynamic = "force-dynamic";

/**
 * Quest AI after a test (plan §3, §4). A student: their own topics in two views (This test and
 * Overall), the questions they got wrong, and whether each explanation is ready. A teacher or the
 * tuition: the class's topics, how many students are weak in each, and re-teaching notes. Only
 * once the results are released. Reading this changes nothing but, the first time, queues the
 * release's preparation (test-insights.ts ensureInsightsJob).
 */
export const GET = route<{ params: { id: string } }>(async (req, { params }) => {
  const session = await requireUser(req);
  const decisions = new Map<string, Promise<boolean>>();
  const { test } = await testFor(session, params.id, decisions);
  if (!(await resultsReleased(test, decisions))) throw new HttpError(409, "Your topics are ready once the results are released.");
  const db = mongoose.connection.db!;
  if (session.role === "student") {
    const attempt = await TestAttempt.findOne({ testId: test._id, tuitionId: test.tuitionId, studentId: session.user._id, submittedAt: { $ne: null } })
      .select("studentId tuitionId answers submittedAt score maxScore correctCount wrongCount skippedCount timeTakenSeconds startedAt endedReason")
      .lean<AttemptRow & { tuitionId: Types.ObjectId }>();
    if (!attempt) throw new HttpError(404, "You didn't take this test, so it has no topics for you.");
    return studentInsights(db, test, attempt);
  }
  return classInsights(db, test);
});
