import mongoose from "mongoose";
import { requireUser } from "@/lib/auth";
import { badRequest, readJson, route } from "@/lib/http";
import { FEEDBACK, KINDS, REASONS } from "@/lib/quest-ai/quality";

export const dynamic = "force-dynamic";

/** Helpful / not helpful on an AI explanation (Quest AI plan Phase 6). One vote per person per piece; a new vote replaces the old. */
export const POST = route(async (req) => {
  const session = await requireUser(req, "student", "teacher", "tuition");
  const body = await readJson(req);
  const contentId = typeof body.contentId === "string" && /^[a-f0-9-]{24,80}$/.test(body.contentId) ? body.contentId : null;
  if (!contentId) throw badRequest("Say which explanation this is about.");
  const kind = KINDS.includes(body.kind as never) ? (body.kind as string) : null;
  if (!kind) throw badRequest(`Choose the kind: ${KINDS.join(", ")}.`);
  if (typeof body.helpful !== "boolean") throw badRequest("Say whether it helped.");
  const reason = body.reason === undefined || body.reason === null ? null : REASONS.includes(body.reason as never) ? (body.reason as string) : null;
  await mongoose.connection.db!.collection(FEEDBACK).updateOne(
    { _id: `${contentId}:${session.userId}` as never },
    { $set: { contentId, kind, helpful: body.helpful, reason, role: session.role, tuitionId: session.tuitionId, at: new Date() } },
    { upsert: true }
  );
  return { ok: true };
});
