// Question difficulty from students' first-try answers (XP_LEVELS_LEADERBOARD_PLAN.md §3): what
// calibration would change, for review before it is switched on. Read-only unless --apply.
//
//   cd D:\TuitionAI-Lab\papers
//   node node_modules/tsx/dist/cli.mjs scripts/difficulty-report.mts                       (report only)
//   node node_modules/tsx/dist/cli.mjs scripts/difficulty-report.mts --apply --confirm-db pcmb   (store the results once)
//
// Prints counts; writes moved.csv and report.json to ../reports/difficulty-calibration/<time>/ (outside
// the repository). They hold question ids, chapter and topic names and rates only: no student data.
// Turning on DIFFICULTY_CALIBRATION=true makes the worker do the --apply step every night.
// MONGODB_URI (and MONGODB_DB) come from the environment; the connection string is never printed.
// papers/.env.local points at production: this script only reads unless --apply is given.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import mongoose from "mongoose";
import { CALIBRATION } from "../src/lib/difficulty/calibrate";
import { calibrateAll } from "../src/lib/difficulty/run";

const argv = process.argv.slice(2);
const opt = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const known = new Set(["--apply", "--confirm-db", "--out"]);
for (const a of argv) if (a.startsWith("--") && !known.has(a)) throw new Error(`Unknown option ${a}`);
const apply = argv.includes("--apply");

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error("Set MONGODB_URI.");
await mongoose.connect(uri, { dbName: process.env.MONGODB_DB || undefined });
const db = mongoose.connection.db!;
try {
  if (apply && opt("--confirm-db") !== db.databaseName) throw new Error(`--apply needs --confirm-db ${db.databaseName}.`);
  const report = await calibrateAll(db, { write: apply });

  const out = resolve(opt("--out") ?? join(import.meta.dirname, "..", "..", "reports", "difficulty-calibration", new Date().toISOString().replace(/[:.]/g, "-")));
  mkdirSync(out, { recursive: true });
  const csv = (v: unknown) => `"${String(v).replace(/"/g, '""')}"`;
  writeFileSync(join(out, "moved.csv"), ["id,subject,standard,chapter,topic,label,calibrated,answers,raw_rate,solve_rate", ...report.moved.map((m) => [m.id, m.subject, m.standard, m.chapter, m.topic, m.label, m.to, m.answers, m.rawRate, m.solveRate].map(csv).join(","))].join("\n") + "\n");
  const { moved, ...counts } = report;
  writeFileSync(join(out, "report.json"), JSON.stringify({ generatedAt: new Date().toISOString(), database: db.databaseName, rules: CALIBRATION, ...counts, movedCount: moved.length }, null, 1));

  console.log(`Database ${db.databaseName}. Questions with first-try answers: ${report.withAnswers}; with ≥ ${CALIBRATION.minAnswers} answers (calibrated): ${report.calibrated}; band differs from the label: ${moved.length}.`);
  for (const [move, n] of Object.entries(report.moves).sort((a, b) => b[1] - a[1])) console.log(`  ${move}: ${n}`);
  for (const [subject, s] of Object.entries(report.bySubject).sort()) console.log(`  ${subject}: ${s.calibrated} calibrated, ${s.moved} move`);
  console.log(apply ? `Stored ${report.written} results.` : "Read only: nothing written.");
  console.log(`Details: ${out}`);
} finally {
  await mongoose.disconnect();
}
