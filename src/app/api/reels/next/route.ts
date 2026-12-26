import { requireUser } from "@/lib/auth";
import { route } from "@/lib/http";
import { nextReels } from "@/lib/reels/serve";

export const dynamic = "force-dynamic";

/**
 * Question Reels: the student's next questions, without their answers (?count=1–3, default 3).
 * The ones waiting come first (a reel set aside comes back with the time it had left), then new
 * ones picked for the student's level. Students only; { available: false } for a program with no
 * question bank, and from 11 PM to 5 AM India time ({ reason: "night", opensAt, opensInMs }).
 */
export const GET = route(async (req) => {
  const session = await requireUser(req, "student");
  const count = Number(req.nextUrl.searchParams.get("count") ?? 3);
  return nextReels(session, Number.isFinite(count) ? count : 3);
});
