import mongoose from "mongoose";
import { requireUser } from "@/lib/auth";
import { HttpError, badRequest, readJson, route } from "@/lib/http";
import { hideContent } from "@/lib/quest-ai/quality";

export const dynamic = "force-dynamic";

/**
 * A teacher hides a bad AI explanation (Quest AI plan D7): it stops being shown at once, to
 * every student, and a new one is queued. Body: { kind: "topic" | "question" | "teacher", reason? }.
 */
export const POST = route<{ params: { id: string } }>(async (req, { params }) => {
  const session = await requireUser(req, "teacher", "tuition");
  const body = await readJson(req);
  if (!/^[a-f0-9-]{24,80}$/.test(params.id)) throw new HttpError(404, "This explanation was not found.");
  const kind = body.kind;
  if (kind !== "topic" && kind !== "question" && kind !== "teacher") throw badRequest("Choose the kind: topic, question or teacher.");
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : null;
  const testId = typeof body.testId === "string" ? body.testId : undefined;
  const index = typeof body.index === "number" ? body.index : undefined;
  return hideContent(mongoose.connection.db!, kind, params.id, { userId: session.userId, tuitionId: session.tuitionId, reason, testId, index });
});
