// Switches one tuition to XP and levels v2 (XP_LEVELS_LEADERBOARD_PLAN.md, decision Q7: one tuition
// first), or back to v1. It sets Tuition.engagement.rulesVersion and recomputes the stored `level` of
// the tuition's students from their unchanged totalXp (the admin user page and the people export read
// the stored level; the app's level is always computed live). v2 levels are never lower than v1.
// Nothing else changes: totals, the ledger, streaks and goals stay as they are.
//
//   cd D:\TuitionAI-Lab\papers
//   node node_modules/tsx/dist/cli.mjs scripts/engagement-rules-v2.mts --tuition <id>                          (dry run: counts only)
//   node node_modules/tsx/dist/cli.mjs scripts/engagement-rules-v2.mts --tuition <id> --apply --confirm-db pcmb
//   node node_modules/tsx/dist/cli.mjs scripts/engagement-rules-v2.mts --tuition <id> --rollback --confirm-db pcmb
//
// MONGODB_URI (and MONGODB_DB) come from the environment; the connection string is never printed.
// papers/.env.local points at production: pass MONGODB_URI explicitly for anything else.
import mongoose from "mongoose";
import type { RulesVersion } from "../src/lib/engagement/config";
import { levelsFor } from "../src/lib/engagement/levels";

const argv = process.argv.slice(2);
const opt = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const flag = (name: string) => argv.includes(name);
const known = new Set(["--tuition", "--apply", "--rollback", "--confirm-db"]);
for (const a of argv) if (a.startsWith("--") && !known.has(a)) throw new Error(`Unknown option ${a}`);

const tuition = opt("--tuition");
if (!tuition || !mongoose.isValidObjectId(tuition)) throw new Error("Pass --tuition <tuition id>.");
if (flag("--apply") && flag("--rollback")) throw new Error("Pass --apply or --rollback, not both.");
const write = flag("--apply") || flag("--rollback");
const target: RulesVersion = flag("--rollback") ? 1 : 2;

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error("Set MONGODB_URI.");
await mongoose.connect(uri, { dbName: process.env.MONGODB_DB || undefined });
const db = mongoose.connection.db!;
if (write && opt("--confirm-db") !== db.databaseName) throw new Error(`Writing needs --confirm-db ${db.databaseName}.`);

const tuitionId = new mongoose.Types.ObjectId(tuition);
const t = await db.collection("tuitions").findOne({ _id: tuitionId }, { projection: { engagement: 1 } });
if (!t) throw new Error("No tuition with that id.");
const current = t.engagement?.rulesVersion === 2 ? 2 : 1;

const { levelForXp } = levelsFor(target);
const students = await db.collection("studentengagements").find({ tuitionId }, { projection: { totalXp: 1, level: 1 } }).toArray();
const changes = students
  .map((s) => ({ _id: s._id, from: s.level ?? 1, to: levelForXp(s.totalXp ?? 0) }))
  .filter((c) => c.from !== c.to);
const up = changes.filter((c) => c.to > c.from).length;

console.log(`Database ${db.databaseName}. Tuition rules: v${current} → v${target}. Students with engagement: ${students.length}; levels to change: ${changes.length} (${up} up, ${changes.length - up} down).`);
if (!write) {
  console.log("Dry run: nothing written. Add --apply (or --rollback) --confirm-db <name> to write.");
} else {
  await db.collection("tuitions").updateOne({ _id: tuitionId }, { $set: { "engagement.rulesVersion": target } });
  if (changes.length) await db.collection("studentengagements").bulkWrite(changes.map((c) => ({ updateOne: { filter: { _id: c._id }, update: { $set: { level: c.to } } } })));
  console.log(`Done: tuition on v${target}, ${changes.length} stored levels updated.`);
}
await mongoose.disconnect();
