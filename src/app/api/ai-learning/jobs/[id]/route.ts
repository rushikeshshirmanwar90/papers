import mongoose from "mongoose";
import { requireUser } from "@/lib/auth";
import { HttpError, route } from "@/lib/http";
import { contentStatus } from "@/lib/quest-ai/queue";

export const dynamic = "force-dynamic";

/**
 * A queued Quest AI explanation (plan §5.4): still being prepared (with its place in line),
 * ready (with the explanation), or failed. Job ids are hashes of what is made, never of who
 * asked, and the content holds no student data, so any signed-in member may poll one.
 */
export const GET = route<{ params: { id: string } }>(async (req, { params }) => {
  await requireUser(req);
  if (!/^[a-f0-9]{24,64}(-r\d+)?$/.test(params.id)) throw new HttpError(404, "This explanation was not found.");
  const status = await contentStatus(mongoose.connection.db!, params.id);
  if (status.status === "missing" || status.status === "unreachable") throw new HttpError(404, "This explanation was not found. Ask for it again.");
  return status;
});
