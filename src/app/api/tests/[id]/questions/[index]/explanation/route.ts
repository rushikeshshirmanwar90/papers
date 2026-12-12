import mongoose from "mongoose";
import { resultsReleased } from "@/lib/attempts";
import { requireUser } from "@/lib/auth";
import { HttpError, route } from "@/lib/http";
import { takeGeneration } from "@/lib/quest-ai/limits";
import { explainable, findQuestionExplanation, generateQuestionExplanation, questionKey } from "@/lib/quest-ai/question-explain";
import { PRIORITY, aiModel, aiQueueReady, contentStatus, queueQuestion } from "@/lib/quest-ai/queue";
import { promoteJob } from "@/lib/infra/queues";
import { testFor } from "@/lib/tests";
import TestAttempt from "@/models/TestAttempt";

export const dynamic = "force-dynamic";

/**
 * Why an answer was wrong (Quest AI plan D4, §5.4): the AI explanation of one question of a released
 * test, checked against its answer key. A student who took the test gets the option they chose
 * first; its teachers and the tuition see the same explanation. Ready: 200 { status: "ready" }.
 * Not made yet: queued at the highest priority (202 { status: "preparing", jobId }), or, with no
 * worker running, made now in this request. The bank's own worked solution never depends on this.
 */
export const GET = route<{ params: { id: string; index: string } }>(async (req, { params }) => {
  const session = await requireUser(req);
  const decisions = new Map<string, Promise<boolean>>();
  const { test } = await testFor(session, params.id, decisions);
  if (!(await resultsReleased(test, decisions))) throw new HttpError(409, "Explanations open once the results are released.");
  const index = Number(params.index);
  const question = Number.isInteger(index) ? test.questions?.[index] : undefined;
  if (!question) throw new HttpError(404, "This question was not found.");
  let chosen: string | null = null;
  if (session.role === "student") {
    const attempt = await TestAttempt.findOne({ testId: test._id, tuitionId: test.tuitionId, studentId: session.user._id, submittedAt: { $ne: null } }).select("answers").lean<{ answers: { index: number; selected: string | null }[] }>();
    if (!attempt) throw new HttpError(404, "You didn't take this test.");
    chosen = attempt.answers.find((a) => a.index === index)?.selected ?? null;
  }
  if (!explainable(question)) return { status: "unavailable", reason: "This question has no answer key to explain." };
  const model = aiModel();
  if (!model) return { status: "unavailable", reason: "AI explanations are turned off. The worked solution is below." };
  const db = mongoose.connection.db!;
  const key = questionKey(question, model);
  const ready = (found: NonNullable<Awaited<ReturnType<typeof findQuestionExplanation>>>) => ({
    status: "ready",
    contentId: found.id,
    explanation: found.value,
    correctAnswer: found.correctAnswer,
    chosen,
    // The chosen option's mistake first, then the rest.
    chosenWhy: chosen ? found.byOption[chosen as "A"] ?? null : null,
    byOption: found.byOption,
  });
  const stored = await findQuestionExplanation(db, key);
  if (stored) return ready(stored);
  if (await aiQueueReady()) {
    const status = await contentStatus(db, key);
    if (status.status === "failed") return { status: "unavailable", reason: "We couldn't write a checked explanation for this question. Use the worked solution below." };
    if (status.status === "preparing") {
      await promoteJob("ai", key, PRIORITY.live);
      return Response.json({ status: "preparing", jobId: key, position: status.position }, { status: 202 });
    }
    if (session.role === "student") await takeGeneration(`me:${session.userId}`);
    const added = await queueQuestion(key, { testId: String(test._id), index }, PRIORITY.live);
    if (added.queued) {
      const now = await contentStatus(db, key);
      return Response.json({ status: "preparing", jobId: key, position: now.status === "preparing" ? now.position : null }, { status: 202 });
    }
  } else if (session.role === "student") await takeGeneration(`me:${session.userId}`);
  // No worker: made now, as explanations were before the queue.
  try {
    return ready(await generateQuestionExplanation(db, question));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return { status: "unavailable", reason: "We couldn't write a checked explanation for this question. Use the worked solution below." };
  }
});
