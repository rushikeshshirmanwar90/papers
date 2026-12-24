import { requireUser } from "@/lib/auth";
import { BOARDS, boardView, cohortOf, leaguesOn, type Board } from "@/lib/engagement/league";
import { oneOf, route } from "@/lib/http";
import { programOf } from "@/lib/school";
import { batchFor } from "@/lib/teaching";

export const dynamic = "force-dynamic";

/**
 * A batch's weekly leaderboard for its teachers and the tuition (?batchId=…&board=batch|cohort,
 * ?week=last): everyone with XP this week, students who hid from batchmates marked, for shout-outs.
 * "cohort" is the batch's class & exam board (every batch of the same program, class and year).
 */
export const GET = route(async (req) => {
  const session = await requireUser(req, "tuition", "teacher");
  const params = req.nextUrl.searchParams;
  const batch = await batchFor(session, params.get("batchId"));
  const board = oneOf({ board: params.get("board") ?? "batch" }, "board", BOARDS, "batch or cohort") as Board;
  const week = params.get("week") === "last" ? "last" : "this";
  if (!(await leaguesOn(session.tuitionId))) return { available: false, reason: "off" };
  const ref = board === "batch" ? { board, boardKey: String(batch._id), name: batch.name } : cohortOf(session.tuitionId, programOf(batch), batch.standard, batch.academicYear);
  if (!ref) return { available: false, reason: "not-on-board" };
  return boardView(ref, session.tuitionId, { teacher: true, week });
});
