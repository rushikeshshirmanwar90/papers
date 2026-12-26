import { requireUser } from "@/lib/auth";
import { readJson, route } from "@/lib/http";
import { leaveReel } from "@/lib/reels/serve";

export const dynamic = "force-dynamic";

/** { id }: the student left mid-question (another tab, the app in the background). Set aside, no XP change. */
export const POST = route(async (req) => {
  const session = await requireUser(req, "student");
  const body = await readJson(req);
  return leaveReel(session, body.id);
});
