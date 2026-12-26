import type { Types } from "mongoose";
import { levelsFor } from "@/lib/engagement/levels";
import { rulesVersionOf } from "@/lib/engagement/config";
import { istWeekEnd, istWeekKey, previousWeekKey } from "@/lib/engagement/time";
import { PROGRAM_INFO, programOf, type Program, type Track } from "@/lib/school";
import Batch from "@/models/Batch";
import LeagueScore, { type LeagueScoreDoc } from "@/models/LeagueScore";
import StudentEngagement from "@/models/StudentEngagement";
import Tuition from "@/models/Tuition";
import User from "@/models/User";

// Weekly leaderboards (XP_LEVELS_LEADERBOARD_PLAN.md §7): "My batch" and "My class & exam"
// (every student of the tuition with the same program, class and academic year, across batches).
// Score = XP earned Monday–Sunday IST, late-night XP excluded. Students see the top 10 and
// themselves, never the bottom; rows show name, level and weekly XP only (never marks). A
// student can hide; teachers see everyone of their boards. A board shows from 4 visible students.

export type Board = "batch" | "cohort";
export const BOARDS: readonly Board[] = ["batch", "cohort"];
export const MIN_MEMBERS = 4;
export const TOP = 10;
/** Rows a teacher's view lists at most. */
const TEACHER_ROWS = 200;

export interface BoardRef {
  board: Board;
  boardKey: string;
  name: string;
}

type Id = { toString(): string } | string;
const str = (id: Id | null | undefined) => (id == null ? "" : String(id));

/** The cohort board of a program, class and academic year in a tuition; null without program or class. */
export function cohortOf(tuitionId: Id, program: Program | null, standard: string | null | undefined, academicYear?: string | null): BoardRef | null {
  if (!program || !standard) return null;
  return { board: "cohort", boardKey: [str(tuitionId), program, standard, academicYear ?? ""].join("|"), name: `${standard} ${PROGRAM_INFO[program].label}` };
}

/** The boards a student is on now: their batch (if any) and their class & exam (if program and class are set). */
export async function boardsOf(studentId: Id, tuitionId: Id): Promise<BoardRef[]> {
  const user = await User.findById(str(studentId)).select("program track standard batchId").lean<{ program?: Program; track?: Track; standard?: string; batchId?: Types.ObjectId | null }>();
  if (!user) return [];
  const batch = user.batchId ? await Batch.findById(user.batchId).select("name academicYear").lean<{ _id: Types.ObjectId; name: string; academicYear?: string }>() : null;
  const boards: BoardRef[] = [];
  if (batch) boards.push({ board: "batch", boardKey: String(batch._id), name: batch.name });
  const cohort = cohortOf(tuitionId, programOf(user), user.standard, batch?.academicYear);
  if (cohort) boards.push(cohort);
  return boards;
}

/**
 * Adds league XP for one award to each board (an upsert per board). A loss (Reels) comes off the
 * week's rows the student has, never below 0, and counts as when they reached their new score.
 */
export async function addLeagueXp(input: { studentId: Id; tuitionId: Id; boards: BoardRef[]; weekKey: string; xp: number; at: Date; hidden: boolean }) {
  if (input.xp < 0) {
    const rows = input.boards.map((b) => ({ weekKey: input.weekKey, board: b.board, boardKey: b.boardKey, studentId: str(input.studentId) }));
    await Promise.all(rows.map((row) => LeagueScore.updateOne(row, { $inc: { xp: input.xp }, $set: { reachedAt: input.at } })));
    await Promise.all(rows.map((row) => LeagueScore.updateOne({ ...row, xp: { $lt: 0 } }, { $set: { xp: 0 } })));
    return;
  }
  if (input.xp === 0) return;
  await Promise.all(
    input.boards.map((b) =>
      LeagueScore.updateOne(
        { weekKey: input.weekKey, board: b.board, boardKey: b.boardKey, studentId: str(input.studentId) },
        { $inc: { xp: input.xp }, $set: { reachedAt: input.at }, $setOnInsert: { tuitionId: str(input.tuitionId), hidden: input.hidden } },
        { upsert: true }
      )
    )
  );
}

/** "Hide me": applies to every board row of the student, past weeks too. */
export async function setLeagueHidden(studentId: Id, hidden: boolean) {
  await Promise.all([
    StudentEngagement.updateOne({ studentId: str(studentId) }, { $set: { leagueHidden: hidden } }),
    LeagueScore.updateMany({ studentId: str(studentId) }, { $set: { hidden } }),
  ]);
}

export interface BoardRow {
  rank: number;
  name: string;
  level: number;
  title: string;
  xp: number;
  you: boolean;
  /** Teachers only: the student hid from their batchmates. */
  hidden?: boolean;
}

export interface BoardView {
  available: true;
  board: Board;
  boardName: string;
  week: string;
  endsAt: string;
  /** Students on the board this week (visible ones, with XP). */
  members: number;
  /** false below MIN_MEMBERS: the app says the board starts when 4 batchmates join. */
  shown: boolean;
  top: BoardRow[];
  me: { rank: number | null; xp: number; toNext: number | null; hidden: boolean } | null;
  /** The student's result on this board last week. */
  lastWeek: { rank: number | null; members: number; xp: number } | null;
}

type Row = Pick<LeagueScoreDoc, "studentId" | "xp" | "reachedAt" | "hidden">;
const better = (row: Pick<Row, "xp" | "reachedAt">) => ({ $or: [{ xp: { $gt: row.xp } }, { xp: row.xp, reachedAt: { $lt: row.reachedAt } }] });

/** Visible rank of a row (1 = top); a hidden student's private rank among the visible ones. */
async function rankOf(scope: { weekKey: string; board: Board; boardKey: string }, row: Row) {
  return 1 + (await LeagueScore.countDocuments({ ...scope, hidden: false, xp: { $gt: 0 }, ...better(row), studentId: { $ne: row.studentId } }));
}

async function namesAndLevels(tuitionId: Id, ids: Types.ObjectId[]) {
  const [users, engagements, tuition] = await Promise.all([
    User.find({ _id: { $in: ids } }).select("name").lean<{ _id: Types.ObjectId; name: string }[]>(),
    StudentEngagement.find({ studentId: { $in: ids } }).select("studentId totalXp").lean<{ studentId: Types.ObjectId; totalXp: number }[]>(),
    Tuition.findById(str(tuitionId)).select("engagement").lean<{ engagement?: { rulesVersion?: number } }>(),
  ]);
  const levels = levelsFor(rulesVersionOf(tuition?.engagement));
  const name = new Map(users.map((u) => [String(u._id), u.name]));
  const total = new Map(engagements.map((e) => [String(e.studentId), e.totalXp ?? 0]));
  return (id: Types.ObjectId) => {
    const progress = levels.levelProgress(total.get(String(id)) ?? 0);
    return { name: name.get(String(id)) ?? "Student", level: progress.level, title: progress.title };
  };
}

/**
 * One board for one week. `viewerId`: the student looking (their own row and rank, the top 10
 * without hidden students). `teacher`: everyone, hidden ones marked, no "you".
 */
export async function boardView(ref: BoardRef, tuitionId: Id, { viewerId, teacher = false, at = new Date(), week = "this" }: { viewerId?: Id; teacher?: boolean; at?: Date; week?: "this" | "last" } = {}): Promise<BoardView> {
  const weekKey = week === "last" ? previousWeekKey(at) : istWeekKey(at);
  const scope = { weekKey, board: ref.board, boardKey: ref.boardKey };
  const visible = { ...scope, hidden: false, xp: { $gt: 0 } };
  const [members, rows, mine, last] = await Promise.all([
    LeagueScore.countDocuments(visible),
    LeagueScore.find(teacher ? { ...scope, xp: { $gt: 0 } } : visible)
      .sort({ xp: -1, reachedAt: 1 })
      .limit(teacher ? TEACHER_ROWS : TOP)
      .lean<Row[]>(),
    viewerId ? LeagueScore.findOne({ ...scope, studentId: str(viewerId) }).lean<Row>() : null,
    viewerId && week === "this" ? LeagueScore.findOne({ weekKey: previousWeekKey(at), board: ref.board, boardKey: ref.boardKey, studentId: str(viewerId) }).lean<Row>() : null,
  ]);
  const who = await namesAndLevels(tuitionId, rows.map((r) => r.studentId));
  let visibleRank = 0;
  const top = rows.map((r) => {
    if (!r.hidden) visibleRank++;
    return { rank: r.hidden ? 0 : visibleRank, ...who(r.studentId), xp: r.xp, you: !!viewerId && String(r.studentId) === str(viewerId), ...(teacher ? { hidden: r.hidden } : {}) };
  });

  let me: BoardView["me"] = null;
  if (viewerId && !teacher) {
    const hidden = mine?.hidden ?? !!(await StudentEngagement.findOne({ studentId: str(viewerId) }).select("leagueHidden").lean<{ leagueHidden?: boolean }>())?.leagueHidden;
    if (mine && mine.xp > 0) {
      const rank = await rankOf(scope, mine);
      // XP to pass the visible student just above (equal XP ranks below whoever got there first).
      const above = rank > 1 ? await LeagueScore.findOne({ ...visible, ...better(mine), studentId: { $ne: mine.studentId } }).sort({ xp: 1, reachedAt: -1 }).lean<Row>() : null;
      me = { rank, xp: mine.xp, toNext: above ? above.xp - mine.xp + 1 : null, hidden };
    } else {
      me = { rank: null, xp: 0, toNext: null, hidden };
    }
  }
  let lastWeek: BoardView["lastWeek"] = null;
  if (last && last.xp > 0) {
    const lastScope = { weekKey: previousWeekKey(at), board: ref.board, boardKey: ref.boardKey };
    lastWeek = { rank: await rankOf(lastScope, last), members: await LeagueScore.countDocuments({ ...lastScope, hidden: false, xp: { $gt: 0 } }), xp: last.xp };
  }
  return {
    available: true,
    board: ref.board,
    boardName: ref.name,
    week: weekKey,
    endsAt: istWeekEnd(week === "last" ? new Date(at.getTime() - 7 * 86_400_000) : at).toISOString(),
    members,
    shown: teacher || members >= MIN_MEMBERS,
    top: teacher || members >= MIN_MEMBERS ? top : [],
    me,
    lastWeek,
  };
}

/** Whether the tuition shows leaderboards (on unless switched off; engagement must be on too). */
export async function leaguesOn(tuitionId: Id) {
  const t = await Tuition.findById(str(tuitionId)).select("engagement").lean<{ engagement?: { enabled?: boolean; leagues?: boolean } }>();
  return t?.engagement?.enabled !== false && t?.engagement?.leagues !== false;
}

/**
 * For a batch's teachers: how many of the batch's students earned XP in the week, the batch's league
 * XP, how many hid, and who earned none ("quiet", by name), so a teacher can reach out before marks
 * drop. Students only of this batch; counts and names, never marks.
 */
export async function batchActivity(batchId: Id, tuitionId: Id, { at = new Date(), week = "this" }: { at?: Date; week?: "this" | "last" } = {}) {
  const weekKey = week === "last" ? previousWeekKey(at) : istWeekKey(at);
  const [students, rows] = await Promise.all([
    User.find({ tuitionId: str(tuitionId), role: "student", batchId: str(batchId) }).select("name").lean<{ _id: Types.ObjectId; name: string }[]>(),
    LeagueScore.find({ weekKey, board: "batch", boardKey: str(batchId), xp: { $gt: 0 } }).select("studentId xp hidden").lean<{ studentId: Types.ObjectId; xp: number; hidden: boolean }[]>(),
  ]);
  const earned = new Set(rows.map((r) => String(r.studentId)));
  return {
    students: students.length,
    active: students.filter((s) => earned.has(String(s._id))).length,
    totalXp: rows.reduce((sum, r) => sum + r.xp, 0),
    hidden: rows.filter((r) => r.hidden).length,
    quiet: students.filter((s) => !earned.has(String(s._id))).map((s) => s.name).sort((a, b) => a.localeCompare(b)),
  };
}
