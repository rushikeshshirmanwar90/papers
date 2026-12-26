import { requireUser } from "@/lib/auth";
import { readJson, route } from "@/lib/http";
import { answerReel } from "@/lib/reels/serve";

export const dynamic = "force-dynamic";

/**
 * { id, selected } or { id, outcome: "skip" | "timeout" }: checked on the server's clock, kept as
 * topic practice, and paid in XP that goes up when right and down when wrong, timed out or
 * skipped. Returns the answer, the solution and the XP. Sending it again changes nothing.
 */
export const POST = route(async (req) => {
  const session = await requireUser(req, "student");
  return answerReel(session, await readJson(req));
});
