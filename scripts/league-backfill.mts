// Fills the weekly leaderboards (LeagueScore) for one IST week from the XP ledger, so the boards
// aren't empty on the day they ship (XP_LEVELS_LEADERBOARD_PLAN.md §7.3). It SETS each student's
// score to the week's league XP (late-night XP excluded), so running it twice changes nothing.
// Boards are the student's current batch and class & exam board. Reads xpevents, users, batches and
// studentengagements; writes only leaguescores.
//
//   cd D:\TuitionAI-Lab\papers
//   node node_modules/tsx/dist/cli.mjs scripts/league-backfill.mts                          (dry run, this week)
//   node node_modules/tsx/dist/cli.mjs scripts/league-backfill.mts --week 2026-W52 --apply --confirm-db pcmb
//
// MONGODB_URI (and MONGODB_DB) come from the environment; the connection string is never printed.
// papers/.env.local points at production: pass MONGODB_URI explicitly for anything else.
import mongoose from "mongoose";
import { connectDB } from "../src/lib/db";
import { boardsOf } from "../src/lib/engagement/league";
import { istWeekKey } from "../src/lib/engagement/time";

const argv = process.argv.slice(2);
const opt = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const known = new Set(["--week", "--apply", "--confirm-db"]);
for (const a of argv) if (a.startsWith("--") && !known.has(a)) throw new Error(`Unknown option ${a}`);
const apply = argv.includes("--apply");
const weekKey = opt("--week") ?? istWeekKey();
if (!/^\d{4}-W\d{2}$/.test(weekKey)) throw new Error("--week looks like 2026-W52");

if (!process.env.MONGODB_URI) throw new Error("Set MONGODB_URI.");
await connectDB();
const db = mongoose.connection.db!;
try {
  if (apply && opt("--confirm-db") !== db.databaseName) throw new Error(`--apply needs --confirm-db ${db.databaseName}.`);
  // Raw collections: a default import of a model file from an .mts script gets the module wrapper, not the model.
  const totals = await db.collection("xpevents").aggregate<{ _id: mongoose.Types.ObjectId; tuitionId: mongoose.Types.ObjectId; xp: number; at: Date }>([
    { $match: { weekKey, league: true, xp: { $gt: 0 } } },
    { $group: { _id: "$studentId", tuitionId: { $first: "$tuitionId" }, xp: { $sum: "$xp" }, at: { $max: "$at" } } },
  ]).toArray();
  const hidden = new Set(
    (await db.collection("studentengagements").find({ studentId: { $in: totals.map((t) => t._id) }, leagueHidden: true }, { projection: { studentId: 1 } }).toArray()).map((e) => String(e.studentId))
  );
  let rows = 0;
  for (const t of totals) {
    const boards = await boardsOf(t._id, t.tuitionId);
    rows += boards.length;
    if (!apply) continue;
    for (const b of boards) {
      await db.collection("leaguescores").updateOne(
        { weekKey, board: b.board, boardKey: b.boardKey, studentId: t._id },
        { $set: { xp: t.xp, reachedAt: t.at, tuitionId: t.tuitionId, hidden: hidden.has(String(t._id)) } },
        { upsert: true }
      );
    }
  }
  console.log(`Database ${db.databaseName}, week ${weekKey}: ${totals.length} students with league XP, ${rows} board rows${apply ? " written" : " (dry run: nothing written)"}.`);
} finally {
  await mongoose.disconnect();
}
