import { requireUser } from "@/lib/auth";
import { BOARDS, boardView, boardsOf, leaguesOn, type Board } from "@/lib/engagement/league";
import { oneOf, route } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * A student's weekly leaderboard (?board=batch|cohort, default batch; ?week=last for last week):
 * the top 10 visible students and the student's own rank (XP_LEVELS_LEADERBOARD_PLAN.md §7).
 * `boards` lists the boards the student is on, for the switch. { available: false, reason } when the
 * tuition has leaderboards off ("off") or the student isn't on that board ("not-on-board").
 */
export const GET = route(async (req) => {
  const session = await requireUser(req, "student");
  const params = req.nextUrl.searchParams;
  const board = oneOf({ board: params.get("board") ?? "batch" }, "board", BOARDS, "batch or cohort") as Board;
  const week = params.get("week") === "last" ? "last" : "this";
  if (!(await leaguesOn(session.tuitionId))) return { available: false, reason: "off" };
  const boards = await boardsOf(session.user._id, session.tuitionId);
  const ref = boards.find((b) => b.board === board);
  const list = boards.map((b) => ({ board: b.board, name: b.name }));
  if (!ref) return { available: false, reason: "not-on-board", boards: list };
  return { ...(await boardView(ref, session.tuitionId, { viewerId: session.user._id, week })), boards: list };
});
