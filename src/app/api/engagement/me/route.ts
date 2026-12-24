import { requireUser } from "@/lib/auth";
import { engagementSnapshot, studentOf } from "@/lib/engagement/award";
import { setLeagueHidden } from "@/lib/engagement/league";
import { HttpError, readJson, route } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * The student's progress for the Home header: XP, level and progress to the
 * next level, today's XP / goal / goalMet, streak and freezes. { enabled: false }
 * when the tuition has engagement switched off. Students only.
 */
export const GET = route(async (req) => {
  const session = await requireUser(req, "student");
  const me = await engagementSnapshot(studentOf(session));
  return me.enabled ? me.me : { enabled: false };
});

/**
 * The student's engagement choices. { leagueHidden: true } hides them from batchmates on the
 * weekly leaderboards (they still see their own rank; teachers still see them).
 */
export const PATCH = route(async (req) => {
  const session = await requireUser(req, "student");
  const body = await readJson(req);
  if (typeof body.leagueHidden !== "boolean") throw new HttpError(400, "Send leagueHidden: true or false.");
  await engagementSnapshot(studentOf(session)); // makes sure the profile exists
  await setLeagueHidden(session.user._id, body.leagueHidden);
  return { leagueHidden: body.leagueHidden };
});
