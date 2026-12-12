// The weekly Quest AI quality report (plan Phase 6): helpful %, what teachers hid, the least
// helpful topic explanations, and how fast weak topics got their explanation after a release.
//
//   cd papers
//   node node_modules/tsx/dist/cli.mjs scripts/quest-ai/report.mts            the last 7 days
//   node node_modules/tsx/dist/cli.mjs scripts/quest-ai/report.mts --days 30
//
// Reads MongoDB only (MONGODB_URI from .env.local); writes nothing.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";

const PAPERS = resolve(import.meta.dirname, "..", "..");
const envFile = join(PAPERS, ".env.local");
const env = existsSync(envFile) ? (parseEnv(readFileSync(envFile, "utf8")) as Record<string, string>) : {};
for (const k of ["MONGODB_URI", "MONGODB_DB"]) if (env[k]) process.env[k] ||= env[k];
if (!process.env.MONGODB_URI) throw new Error("Set MONGODB_URI in .env.local.");
const days = Number(process.argv[process.argv.indexOf("--days") + 1]) || 7;

const { MongoClient } = await import("mongodb");
const { qualityReport } = await import("../../src/lib/quest-ai/quality");
const client = new MongoClient(process.env.MONGODB_URI, { appName: "quest-ai-report" });
await client.connect();
const db = client.db(process.env.MONGODB_DB || "pcmb");
const since = new Date(Date.now() - days * 86_400_000);
const report = await qualityReport(db, since);

// Success measure 1 (plan §10): weak topics with an explanation within an hour of the release.
const runs = await db.collection("ai_test_insight_runs").find({ at: { $gte: since } }).toArray();
let weak = 0, inTime = 0;
for (const run of runs) {
  const snaps = await db.collection("ai_test_insights").find({ testId: { $exists: true }, _id: { $regex: `^${run._id}-` } as never }, { projection: { topics: 1 } }).toArray();
  const cells = new Set(snaps.flatMap((s) => (s.topics as { level: string; cell: string | null; explainLevel: string | null; mode: string }[]).filter((t) => t.level === "weak" && t.cell).map((t) => JSON.stringify([t.cell, t.explainLevel, t.mode]))));
  for (const c of cells) {
    const [cell, level, mode] = JSON.parse(c);
    weak++;
    const idx = await db.collection("ai_topic_index").findOne({ cell, level, mode });
    if (idx && (idx.at as Date).getTime() - (run.at as Date).getTime() <= 3600_000) inTime++;
  }
}

console.log(`Quest AI quality, last ${days} days`);
console.log(`Votes: ${report.votes}`);
for (const [kind, k] of Object.entries(report.byKind)) console.log(`  ${kind}: ${k.helpfulPercent ?? "-"}% helpful of ${k.votes}`);
console.log(`Not helpful because: ${JSON.stringify(report.notHelpfulReasons)}`);
console.log(`Hidden by teachers: ${report.hidden}`);
console.log(`Weak topics ready within an hour of release: ${weak ? Math.round((inTime / weak) * 100) : "-"}% (${inTime}/${weak}; target 95%)`);
console.log("Least helpful topic explanations:");
for (const w of report.worstTopics) console.log(`  ${w.helpfulPercent}% of ${w.votes}  ${w.topic} (${w.level ?? "neutral"}, ${w.mode})`);
await client.close();
