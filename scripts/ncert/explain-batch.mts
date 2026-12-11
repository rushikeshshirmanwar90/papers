/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from generated run files and MongoDB documents */
// Offline batch: Quest AI explanations for every grounded syllabus topic, generated ahead with the local Ollama model
// through the app's own path (topic evidence -> passageContext -> explain), so a student is served instantly.
//
//   cd papers
//   node node_modules/tsx/dist/cli.mjs scripts/ncert/explain-batch.mts --status                 how far the newest run got (reads files only)
//   node node_modules/tsx/dist/cli.mjs scripts/ncert/explain-batch.mts --limit 3                a new run, stopping after 3 topics (pilot)
//   node node_modules/tsx/dist/cli.mjs scripts/ncert/explain-batch.mts --resume latest          continue the newest run where it stopped
//   options: --modes simpler,example,detailed (default simpler)  --subject Physics  --limit N  --node <audit node id>
//
// Topics: in-syllabus evidence records at a grounding confidence (high, medium, chapter-summary), one per Vedclasses topic
// (Physics/Chemistry topics shared by JEE and NEET are generated once), most-practised first. Explanations are
// level-neutral (no student data). Each is stored in pcmb.ai_topic_explanations (user-authorised 2026-12-06), where the
// app serves it at once; one already stored (by an earlier run or by a student's live request) is not generated again.
// A copy goes to reports/ncert-explanations/<run>/explanations.jsonl, appended as each one finishes, so an interruption
// loses at most the topic in progress. Ctrl+C once finishes the current topic and stops; twice quits at once. One run at a time (lock).
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";

const PAPERS = resolve(import.meta.dirname, "..", "..");
// Local material that is never committed (NCERT PDFs, generated runs, reports, backups) lives beside the
// repository by default; NCERT_WORKSPACE points elsewhere. Committed inputs are under papers/data/ncert-grounding.
const WORKSPACE = resolve(process.env.NCERT_WORKSPACE ?? join(PAPERS, ".."));
const RUNS = join(WORKSPACE, "reports", "ncert-explanations");
const LOCK = join(RUNS, ".run.lock");
const env = parseEnv(readFileSync(join(PAPERS, ".env.local"), "utf8")) as Record<string, string>;
// The app's modules read these at import, as the app does from .env.local; the script opens its own read-only client.
for (const k of ["MONGODB_URI", "AI_LEARNING_OLLAMA_MODEL", "AI_LEARNING_OLLAMA_URL"]) if (env[k]) process.env[k] ||= env[k];

const argv = process.argv.slice(2);
const opt = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
for (const a of argv) if (a.startsWith("--") && !["--status", "--resume", "--limit", "--modes", "--subject", "--node"].includes(a)) throw new Error(`Unknown option ${a}`);
const MODES = (opt("--modes") ?? "simpler").split(",").map((m) => m.trim()).filter(Boolean);
for (const m of MODES) if (!["simpler", "example", "detailed"].includes(m)) throw new Error(`Unknown mode ${m}`);
const LIMIT = opt("--limit") ? Number(opt("--limit")) : Infinity;
const GROUNDED = ["high", "medium", "chapter-summary"];
const keyOf = (nodeId: string, mode: string) => `${nodeId}|${mode}`;

const runDirs = () => (existsSync(RUNS) ? readdirSync(RUNS).filter((d) => existsSync(join(RUNS, d, "run-config.json"))).sort() : []);
const readDone = (dir: string): Map<string, Record<string, any>> => {
  const out = new Map<string, Record<string, any>>();
  const file = join(dir, "explanations.jsonl");
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); out.set(r.key, r); } catch { /* a line cut short by a hard kill: that topic is redone */ }
  }
  return out;
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

if (argv.includes("--status")) {
  const dir = runDirs().at(-1);
  if (!dir) { console.log("No run yet."); process.exit(0); }
  const cfg = JSON.parse(readFileSync(join(RUNS, dir, "run-config.json"), "utf8"));
  const done = [...readDone(join(RUNS, dir)).values()];
  const ok = done.filter((r) => r.status === "ok");
  const lock = existsSync(LOCK) ? JSON.parse(readFileSync(LOCK, "utf8")) : null;
  const avg = ok.length ? Math.round(ok.reduce((s, r) => s + r.seconds, 0) / ok.length) : null;
  const remaining = cfg.selection.length - ok.length;
  console.log([
    `Run:        ${join(RUNS, dir)}`, `Modes:      ${cfg.modes.join(", ")}${cfg.resumedFrom ? ` (resumed from ${cfg.resumedFrom})` : ""}`,
    `Selection:  ${cfg.selection.length} | done ${ok.length} | errors ${done.length - ok.length} | remaining ${remaining}`,
    `Speed:      ${avg ? `${avg} s each, about ${Math.round((remaining * avg) / 3600)} h left (estimate)` : "-"}`,
    `Running:    ${lock && alive(lock.pid) ? `yes (pid ${lock.pid})` : "no"}`, `Next:       --resume latest`,
  ].join("\n"));
  process.exit(0);
}

// ─── selection ─────────────────────────────────────────────────────────────
const { explanationEvidence, readNodeId } = await import("../../src/lib/syllabus-mapping/resolve");
const { passageContext } = await import("../../src/lib/ai-learning/textbook-context");
const { explain, PROMPT_VERSION } = await import("../../src/lib/ai-learning/explain");
const { MongoClient } = createRequire(join(PAPERS, "package.json"))("mongodb") as typeof import("mongodb");
// Reads evidence and passages; writes only ai_topic_explanations (explanation-store.ts).
const client = new MongoClient(env.MONGODB_URI, { appName: "explain-batch" });
await client.connect();
const db = client.db(env.MONGODB_DB || "pcmb");

if (existsSync(LOCK)) {
  const lock = JSON.parse(readFileSync(LOCK, "utf8"));
  if (alive(lock.pid)) throw new Error(`Another run is in progress (pid ${lock.pid}, ${lock.dir}).`);
}
mkdirSync(RUNS, { recursive: true });
const previous = opt("--resume") === "latest" ? runDirs().at(-1) : undefined;
if (opt("--resume") && !previous) throw new Error("Nothing to resume.");
const prevCfg = previous ? JSON.parse(readFileSync(join(RUNS, previous, "run-config.json"), "utf8")) : null;

let selection: { nodeId: string; appId: string; subject: string; standard: string; chapter: string; topic: string; exams: string[]; questionCount: number }[];
if (prevCfg) selection = prevCfg.selection;
else {
  const filter: Record<string, unknown> = { kind: "mapping", "data.layer": "topic-evidence", "data.scope": "in-syllabus", "data.confidence": { $in: GROUNDED } };
  if (opt("--subject")) filter.subject = opt("--subject");
  if (opt("--node")) filter["data.auditNodeId"] = opt("--node");
  const rows = await db.collection("ai_syllabus_mappings").find(filter, { projection: { _id: 0, identity: 1, versionId: 1, data: 1 } }).toArray();
  const byNode = new Map<string, (typeof selection)[number]>();
  for (const r of rows) {
    const d = r.data as Record<string, any>;
    const entry = byNode.get(d.auditNodeId) ?? { nodeId: d.auditNodeId, appId: (r.identity as string).replace(/^evidence:/, ""), subject: d.node.subject, standard: d.node.standard, chapter: d.node.chapter, topic: d.node.topic, exams: [] as string[], questionCount: d.questionCount };
    entry.exams.push(String(r.versionId).replace("unversioned:", ""));
    byNode.set(d.auditNodeId, entry);
  }
  selection = [...byNode.values()].sort((a, b) => b.questionCount - a.questionCount || a.nodeId.localeCompare(b.nodeId));
}
const modes: string[] = prevCfg?.modes ?? MODES;

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const dir = join(RUNS, `${stamp}${prevCfg ? "-resumed" : ""}`);
mkdirSync(dir);
const carried = previous ? [...readDone(join(RUNS, previous)).values()].filter((r) => r.status === "ok") : [];
writeFileSync(join(dir, "explanations.jsonl"), carried.map((r) => JSON.stringify({ ...r, carriedFrom: r.carriedFrom ?? previous })).join("\n") + (carried.length ? "\n" : ""));
writeFileSync(join(dir, "run-config.json"), JSON.stringify({ createdAt: new Date().toISOString(), modes, model: env.AI_LEARNING_OLLAMA_MODEL, promptVersion: PROMPT_VERSION, resumedFrom: previous ?? null, selection }, null, 1));
writeFileSync(LOCK, JSON.stringify({ pid: process.pid, dir }));
let stopping = false;
process.on("SIGINT", () => { if (stopping) process.exit(130); stopping = true; console.log("\nStopping after the current topic (Ctrl+C again to quit now)."); });

// Results of runs made before the store existed are put in it (same prompt version and model only).
const { explanationId, findExplanation, saveExplanation } = await import("../../src/lib/ai-learning/explanation-store");
let seeded = 0;
for (const r of carried) {
  if (r.promptVersion !== PROMPT_VERSION || r.model !== env.AI_LEARNING_OLLAMA_MODEL || !r.fingerprint) continue;
  const area = { subject: r.subject, standard: r.standard, chapter: r.chapter, topic: r.topic, title: r.topic };
  const id = explanationId(PROMPT_VERSION, r.model, r.mode, null, r.fingerprint, area);
  if (await findExplanation(db, [id])) continue;
  const value = { mode: r.mode, text: r.text, notice: r.notice, generated: true as const, grounded: r.grounded, source: r.source, ...(r.related?.length ? { related: r.related } : {}) };
  await saveExplanation(db, { id, value, promptVersion: PROMPT_VERSION, model: r.model, level: null, fingerprint: r.fingerprint, area, exam: r.exams?.length > 1 ? "JEE or NEET" : r.exams?.[0], origin: "batch" });
  seeded++;
}
if (seeded) console.log(`Stored ${seeded} explanation(s) from earlier runs.`);

// ─── generation ────────────────────────────────────────────────────────────
const done = new Set(carried.map((r) => r.key));
let generated = 0;
try {
  for (const t of selection) {
    if (stopping || generated >= LIMIT) break;
    let attempted = false;
    for (const mode of modes) {
      const key = keyOf(t.nodeId, mode);
      if (done.has(key) || stopping) continue;
      attempted = true;
      const parsed = readNodeId(t.appId);
      const started = Date.now();
      let record: Record<string, unknown>;
      try {
        if (parsed.status !== "ok") throw new Error(`node id ${parsed.status}`);
        const found = await explanationEvidence(db, parsed.node);
        const ctx = found ? passageContext(found.passages, found.facts) : null;
        if (!ctx) throw new Error("no usable evidence passages");
        const exam = t.exams.length > 1 ? "JEE or NEET" : t.exams[0];
        const out = await explain(`batch:${t.nodeId}:${mode}`, { title: t.topic, subject: t.subject, chapter: t.chapter, topic: t.topic, standard: t.standard, exam, understanding: null }, mode as never, ctx, fetch, db, "batch");
        record = { key, status: "ok", nodeId: t.nodeId, appId: t.appId, exams: t.exams, subject: t.subject, standard: t.standard, chapter: t.chapter, topic: t.topic, mode,
          model: env.AI_LEARNING_OLLAMA_MODEL, promptVersion: PROMPT_VERSION, fingerprint: ctx.fingerprint, grounded: out.grounded, source: out.source, related: out.related ?? [],
          formulas: ctx.facts?.formulas ?? [], notice: out.notice, text: out.text, seconds: Math.round((Date.now() - started) / 1000), generatedAt: new Date().toISOString(),
          // Answered in under a few seconds: it was already in the store, not generated now.
          fromStore: Date.now() - started < 5000 };
      } catch (error) {
        record = { key, status: "error", nodeId: t.nodeId, topic: t.topic, mode, error: String((error as Error)?.message ?? error), seconds: Math.round((Date.now() - started) / 1000), generatedAt: new Date().toISOString() };
      }
      appendFileSync(join(dir, "explanations.jsonl"), JSON.stringify(record) + "\n");
      if (record.status === "ok") done.add(key);
      console.log(`${record.status === "ok" ? "ok   " : "ERROR"} ${String(record.seconds).padStart(4)}s  ${t.subject} ${t.standard} | ${t.chapter} | ${t.topic} [${mode}]${record.status === "ok" ? "" : `  ${record.error}`}`);
    }
    if (attempted) generated++; // --limit counts topics worked on in this run, not ones carried over
  }
} finally {
  await client.close().catch(() => {});
  rmSync(LOCK, { force: true });
}
const all = [...readDone(dir).values()];
console.log(JSON.stringify({ run: dir, selection: selection.length, modes, done: all.filter((r) => r.status === "ok").length, errors: all.filter((r) => r.status === "error").length }));
