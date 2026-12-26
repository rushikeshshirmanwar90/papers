import { requireUser } from "@/lib/auth";
import { readJson, route } from "@/lib/http";
import { startReel } from "@/lib/reels/serve";

export const dynamic = "force-dynamic";

/** { id }: the reel is on screen, so the server's 60-second clock runs. Returns the time left. */
export const POST = route(async (req) => {
  const session = await requireUser(req, "student");
  const body = await readJson(req);
  return startReel(session, body.id);
});
