/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from generated run files and MongoDB documents */
// Vedclasses ↔ NCERT crosswalk proposals judged by a LOCAL Ollama model. READ-ONLY on MongoDB.
//
//   cd papers
//   node node_modules/tsx/dist/cli.mjs scripts/ncert/ai-syllabus-crosswalk-ollama.mts --mode pilot            (40 balanced nodes)
//   node node_modules/tsx/dist/cli.mjs scripts/ncert/ai-syllabus-crosswalk-ollama.mts --status                (how far the last run got)
//   node node_modules/tsx/dist/cli.mjs scripts/ncert/ai-syllabus-crosswalk-ollama.mts --resume latest         (finish the last run)
//   node node_modules/tsx/dist/cli.mjs scripts/ncert/ai-syllabus-crosswalk-ollama.mts --mode full --confirm-full --resume latest
// Each node is appended to ai-crosswalk-decisions.jsonl as soon as it is decided, so an interruption
// (Ctrl+C, closed window, power loss) loses at most the node in progress; --resume latest continues.
//
// Options: --mode pilot|full  --resume <runDir|latest>  --limit N  --subject Physics  --standard 11th  --node <nodeId> (repeatable)
//          --dry-run  --model qwen3.5:4b  --ollama http://localhost:11434  --questions 4  --max-candidates 4  --passage-chars 2200
//          --per-cell 2  --num-ctx 8192  --timeout-min 15  --retries 2  --audit-dir <dir>
//
// Inputs: the final Vedclasses–NCERT audit (vedclasses/ncert inventories, candidate matches), plus
// pcmb.questions and pcmb.textbooks read with find/aggregate only. The model judges whether the
// supplied NCERT passages teach each topic; this script only prepares inputs, validates replies and
// writes reports. Every run writes a NEW timestamped directory under reports/bank-ncert-ollama/;
// --resume copies the earlier run's completed records into the new one and processes the rest.
// Question and textbook text go only to the local Ollama endpoint. The connection string is never printed.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import {
  buildLeanPrompt, buildUserPrompt, cleanText, clip, excerptPassage, keyTerms, LEAN_SYSTEM_PROMPT, leanSchema, pilotSample, responseSchema, reviewReasons, selectQuestions, SYSTEM_PROMPT, tierOf, topTerms,
  validateResponse, type PromptBlocked, type PromptCandidate, type PromptQuestion, type QuestionMeta, type ValidResponse,
} from "./lib/ai-crosswalk.mjs";

const PAPERS = resolve(import.meta.dirname, "..", "..");
// Local material that is never committed (NCERT PDFs, generated runs, reports, backups) lives beside the
// repository by default; NCERT_WORKSPACE points elsewhere. Committed inputs are under papers/data/ncert-grounding.
const WORKSPACE = resolve(process.env.NCERT_WORKSPACE ?? join(PAPERS, ".."));
const OUT_BASE = join(WORKSPACE, "reports", "bank-ncert-ollama");
const DEFAULT_AUDIT = join(PAPERS, "data", "ncert-grounding", "audit");
const require = createRequire(join(PAPERS, "package.json"));
const { MongoClient } = require("mongodb") as typeof import("mongodb");

// ─── arguments ─────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const opt = (name: string, fallback?: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const all = (name: string) => argv.flatMap((a, i) => (a === name ? [argv[i + 1]] : []));
const flag = (name: string) => argv.includes(name);
const num = (name: string, fallback: number) => { const v = opt(name); const n = v === undefined ? fallback : Number(v); if (!Number.isFinite(n) || n < 0) throw new Error(`${name} needs a number`); return n; };
const known = new Set(["--status", "--profile", "--mode", "--resume", "--limit", "--subject", "--standard", "--node", "--dry-run", "--model", "--ollama", "--questions", "--max-candidates", "--passage-chars", "--per-cell", "--num-ctx", "--timeout-min", "--retries", "--audit-dir", "--confirm-full"]);
for (const a of argv) if (a.startsWith("--") && !known.has(a)) throw new Error(`Unknown option ${a}`);

const optNum = (name: string) => (opt(name) === undefined ? undefined : num(name, 0));
// A resumed run keeps its profile and tuning unless they are passed again.
const resumedArgs: Record<string, any> = (() => {
  const r = opt("--resume");
  if (!r || flag("--status")) return {};
  try { return JSON.parse(readFileSync(join(resolveResume(r), "run-config.json"), "utf8")).args ?? {}; } catch { return {}; }
})();
const PROFILE = (opt("--profile") ?? resumedArgs.profile ?? "full") as "full" | "lean";
if (!["full", "lean"].includes(PROFILE)) throw new Error("--profile must be full or lean");
// lean: a short check (2 questions, 3 passages of ~900 characters, a small reply) for the unsure nodes.
const DEFAULTS = PROFILE === "lean" ? { questions: 2, maxCandidates: 3, passageChars: 900, outputTokens: 320 } : { questions: 4, maxCandidates: 4, passageChars: 2200, outputTokens: 1100 };
const tuned = (name: string, key: "questions" | "maxCandidates" | "passageChars") => optNum(name) ?? (resumedArgs.profile === PROFILE ? resumedArgs[key] : undefined) ?? DEFAULTS[key];

const ARGS = {
  profile: PROFILE, mode: opt("--mode") as "pilot" | "full" | "unsure" | undefined, resume: opt("--resume"), limit: opt("--limit") ? num("--limit", 0) : undefined,
  subject: opt("--subject"), standard: opt("--standard"), nodes: all("--node"), dryRun: flag("--dry-run"), confirmFull: flag("--confirm-full"), status: flag("--status"),
  model: opt("--model", "qwen3.5:4b")!, ollama: opt("--ollama", "http://localhost:11434")!.replace(/\/$/, ""),
  questions: tuned("--questions", "questions"), maxCandidates: tuned("--max-candidates", "maxCandidates"), passageChars: tuned("--passage-chars", "passageChars"), perCell: num("--per-cell", 2),
  numCtx: num("--num-ctx", 8192), timeoutMs: num("--timeout-min", 15) * 60000, retries: num("--retries", 2), auditDir: opt("--audit-dir", DEFAULT_AUDIT)!,
};
if (ARGS.mode && !["pilot", "full", "unsure"].includes(ARGS.mode)) throw new Error("--mode must be pilot, full or unsure");
if (!ARGS.mode && !ARGS.resume && !ARGS.status) throw new Error("Pass --mode pilot|full|unsure, --resume <runDir|latest>, or --status.");
if (ARGS.questions < 1 || ARGS.questions > 6) throw new Error("--questions must be 1–6");
if (ARGS.maxCandidates < 1 || ARGS.maxCandidates > 6) throw new Error("--max-candidates must be 1–6");
const MIN_CANDIDATES = Math.min(3, ARGS.maxCandidates);
const OUTPUT_TOKENS = DEFAULTS.outputTokens;
// Prompt size limit: what fits num_ctx after the reply, at a conservative 3 characters per token.
const PROMPT_TOKEN_BUDGET = ARGS.numCtx - OUTPUT_TOKENS - 300;

// ─── audit inputs (read-only) ──────────────────────────────────────────────
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
for (const f of ["vedclasses-inventory.json", "ncert-inventory.json", "candidate-matches.json"]) if (!existsSync(join(ARGS.auditDir, f))) throw new Error(`Missing audit file ${f} in ${ARGS.auditDir}`);
type VcNode = { nodeId: string; appNodeIds: Record<string, string>; subject: string; standard: string; examCategory: string; programs: string[]; chapter: string; chapterPart: string | null; topic: string; questionCount: number; pyqJEE: number; pyqNEET: number; bestNcertChapter?: { code: string | null; score: number } };
type Section = Record<string, any> & { sectionId: string; inDatabase: boolean; chapterCode: string; sectionNumber: string; section: string; qualityGrade: string; qualityIssues: string[] };
type CandRow = Record<string, any> & { nodeId: string; status: string; rank: number | null; sectionId: string | null; score: number };
const vcNodes: VcNode[] = readJson(join(ARGS.auditDir, "vedclasses-inventory.json")).nodes;
const sections: Section[] = readJson(join(ARGS.auditDir, "ncert-inventory.json")).sections;
const candRows: CandRow[] = readJson(join(ARGS.auditDir, "candidate-matches.json")).candidates;
const nodeById = new Map(vcNodes.map((n) => [n.nodeId, n]));
const sectionById = new Map(sections.map((s) => [s.sectionId, s]));
const rowsByNode = new Map<string, CandRow[]>();
for (const r of candRows) rowsByNode.set(r.nodeId, [...(rowsByNode.get(r.nodeId) ?? []), r]);
const ORDER = ["exact_name_candidate", "strong_candidate", "partial_candidate", "needs_manual_review", "weak_candidate", "unmapped"];
const bestStatus = new Map<string, string>();
for (const r of candRows) { const cur = bestStatus.get(r.nodeId); if (!cur || ORDER.indexOf(r.status) < ORDER.indexOf(cur)) bestStatus.set(r.nodeId, r.status); }

// ─── run directory, selection, resume ──────────────────────────────────────
type DecisionRecord = Record<string, any> & { nodeId: string; finalStatus: string };
/** Checkpoint records. A line cut short by a hard kill is skipped (that node is simply processed again). */
const readJsonl = (path: string): DecisionRecord[] => {
  if (!existsSync(path)) return [];
  const out: DecisionRecord[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { console.warn(`Skipping an incomplete checkpoint line in ${path} (interrupted write); that node will be redone.`); }
  }
  return out;
};
const LOCK = join(OUT_BASE, ".run.lock");
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };
const activeLock = (): { pid: number; run: string; startedAt: string } | null => {
  try { const l = JSON.parse(readFileSync(LOCK, "utf8")); return l.pid !== process.pid && alive(l.pid) ? l : null; } catch { return null; }
};
function resolveResume(spec: string) {
  if (spec !== "latest") return resolve(spec);
  const dirs = existsSync(OUT_BASE) ? readdirSync(OUT_BASE).filter((d) => !d.endsWith("-dryrun") && existsSync(join(OUT_BASE, d, "run-config.json"))).sort() : [];
  if (!dirs.length) throw new Error(`No earlier run in ${OUT_BASE} to resume.`);
  return join(OUT_BASE, dirs.at(-1)!);
}
// --status: how far the latest (or given) run got. Reads files only; no database, no model, no new directory.
if (ARGS.status) {
  const dir = resolveResume(ARGS.resume ?? "latest");
  const cfg = readJson(join(dir, "run-config.json"));
  const recs = readJsonl(join(dir, "ai-crosswalk-decisions.jsonl"));
  const sel = new Set<string>(cfg.selection ?? []);
  const ok = new Set(recs.filter((r) => r.finalStatus !== "error").map((r) => r.nodeId));
  const errors = new Set(recs.filter((r) => r.finalStatus === "error" && !ok.has(r.nodeId)).map((r) => r.nodeId));
  const remaining = [...sel].filter((id) => !ok.has(id)).length;
  const tally: Record<string, number> = {};
  for (const r of recs) tally[r.finalStatus] = (tally[r.finalStatus] ?? 0) + 1;
  const lock = activeLock();
  console.log([
    `Run:        ${dir}`, `Mode:       ${cfg.mode}${cfg.resumedFrom ? ` (resumed from ${cfg.resumedFrom})` : ""}, started ${cfg.createdAt}`,
    `Selection:  ${sel.size} nodes | completed ${ok.size} | errors to retry ${errors.size} | remaining ${remaining}`,
    `Statuses:   ${JSON.stringify(tally)}`,
    `Running:    ${lock ? `yes (pid ${lock.pid}, ${lock.run})` : "no"}`,
    `Reports:    ${existsSync(join(dir, "run-summary.md")) ? "written" : lock ? "not yet (run in progress)" : "not written: still running, or it was interrupted (the next --resume writes them)"}`,
    remaining ? `Next:       --resume latest   (processes the ${remaining} remaining node(s) into a new run directory)` : `Next:       ${cfg.mode === "pilot" ? "pilot complete; full run: --mode full --confirm-full --resume latest" : "complete"}`,
  ].join("\n"));
  process.exit(0);
}

let prior: { dir: string; config: Record<string, any>; records: DecisionRecord[] } | null = null;
if (ARGS.resume) {
  const dir = resolveResume(ARGS.resume);
  if (!existsSync(join(dir, "run-config.json"))) throw new Error(`${dir} is not a crosswalk run directory.`);
  prior = { dir, config: readJson(join(dir, "run-config.json")), records: readJsonl(join(dir, "ai-crosswalk-decisions.jsonl")) };
}
const mode = (ARGS.mode ?? prior?.config.mode) as "pilot" | "full" | "unsure";
// Starting a full run needs --confirm-full; resuming one that was already started does not.
if (mode === "full" && !ARGS.dryRun && !ARGS.confirmFull && prior?.config.mode !== "full") throw new Error("Starting full processing of every node needs --confirm-full (it is never started implicitly).");
let selection: VcNode[];
if (prior && prior.config.mode === mode && Array.isArray(prior.config.selection)) selection = prior.config.selection.map((id: string) => nodeById.get(id)).filter((n): n is VcNode => !!n);
else if (mode === "pilot") selection = pilotSample(vcNodes, bestStatus, ARGS.perCell);
// unsure: nodes whose best usable candidate is not an exact-name or strong match (exact/strong are written without a model).
else if (mode === "unsure") selection = vcNodes.filter((n) => tierOf(rowsByNode.get(n.nodeId) ?? [], sectionById as never, n.bestNcertChapter?.score ?? 0) === "unsure");
else selection = [...vcNodes];
if (ARGS.subject) selection = selection.filter((n) => n.subject === ARGS.subject);
if (ARGS.standard) selection = selection.filter((n) => n.standard === ARGS.standard);
if (ARGS.nodes.length) selection = selection.filter((n) => ARGS.nodes.includes(n.nodeId));
// Completed = any record that is not an error; errors are retried on resume.
const carried = (prior?.records ?? []).filter((r) => r.finalStatus !== "error" && selection.some((n) => n.nodeId === r.nodeId));
const done = new Set(carried.map((r) => r.nodeId));
let todo = selection.filter((n) => !done.has(n.nodeId));
if (ARGS.limit !== undefined) todo = todo.slice(0, ARGS.limit);
if (prior && !todo.length && existsSync(join(prior.dir, "run-summary.md"))) {
  console.log(`Nothing remaining: all ${selection.length} selected nodes are complete in ${prior.dir}.${mode === "pilot" ? " To process every node: --mode full --confirm-full --resume latest" : ""}`);
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
mkdirSync(OUT_BASE, { recursive: true });
// One model run at a time: two would process the same nodes. A lock left by a killed process is stale (its pid is gone) and is replaced.
const held = activeLock();
if (held && !ARGS.dryRun) throw new Error(`Another crosswalk run is in progress (pid ${held.pid}, ${held.run}). Wait for it to finish, or stop it first.`);
const RUN = join(OUT_BASE, `${stamp}-${mode}${PROFILE === "lean" ? "-lean" : ""}${ARGS.dryRun ? "-dryrun" : ""}`);
mkdirSync(RUN); // throws if it exists: nothing is ever overwritten
if (!ARGS.dryRun) {
  writeFileSync(LOCK, JSON.stringify({ pid: process.pid, run: RUN, startedAt: new Date().toISOString() }));
  process.on("exit", () => { try { if (JSON.parse(readFileSync(LOCK, "utf8")).pid === process.pid) unlinkSync(LOCK); } catch { /* already gone */ } });
}
mkdirSync(join(RUN, "model-io"));
const DECISIONS_FILE = join(RUN, "ai-crosswalk-decisions.jsonl");
writeFileSync(DECISIONS_FILE, "");
for (const r of carried) appendFileSync(DECISIONS_FILE, JSON.stringify({ ...r, carriedFrom: r.carriedFrom ?? prior!.dir }) + "\n");
const log = (s: string) => console.log(s);
log(`Run ${RUN}\nMode ${mode}${ARGS.dryRun ? " (dry run: no model calls)" : ""}. Selection ${selection.length}, carried over ${carried.length}, to process now ${todo.length}.`);

// ─── Ollama (local only) ───────────────────────────────────────────────────
function postJson(path: string, body: unknown, timeoutMs: number, method = "POST"): Promise<any> {
  const url = new URL(ARGS.ollama + path);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error("Refusing a non-local Ollama endpoint: question content must stay on this machine.");
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((ok, fail) => {
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, { method, headers: data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {} }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        try { const j = JSON.parse(text); if (res.statusCode && res.statusCode >= 400) fail(new Error(`Ollama HTTP ${res.statusCode}: ${j.error ?? text.slice(0, 200)}`)); else ok(j); }
        catch { fail(new Error(`Ollama returned non-JSON (HTTP ${res.statusCode}): ${text.slice(0, 200)}`)); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error(`Ollama request timed out after ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    req.on("error", (e) => { clearTimeout(timer); fail(e); });
    req.on("close", () => clearTimeout(timer));
    if (data) req.write(data);
    req.end();
  });
}
const modelOptions = (attempt: number) => ({ temperature: attempt ? 0.2 : 0, top_k: 20, top_p: 0.95, presence_penalty: 0, repeat_penalty: 1, seed: 42 + attempt, num_ctx: ARGS.numCtx, num_predict: OUTPUT_TOKENS });
async function chat(model: string, messages: { role: string; content: string }[], format: unknown, attempt: number) {
  return postJson("/api/chat", { model, messages, format, stream: false, think: false, keep_alive: "30m", options: modelOptions(attempt) }, ARGS.timeoutMs);
}
async function preflight() {
  const version = await postJson("/api/version", undefined, 10000, "GET").catch((e) => { throw new Error(`Ollama is not reachable at ${ARGS.ollama}: ${e.message}`); });
  const tags = await postJson("/api/tags", undefined, 10000, "GET");
  const installed: string[] = (tags.models ?? []).map((m: { name: string }) => m.name);
  // The exact name, or a single installed tag of that model (qwen3.5:4b → qwen3.5:4b-q4_K_M). Never pulls a model.
  const exact = installed.find((n) => n === ARGS.model || n === `${ARGS.model}:latest`);
  const variants = installed.filter((n) => n.startsWith(`${ARGS.model}-`));
  const model = exact ?? (variants.length === 1 ? variants[0] : null);
  if (!model) throw new Error(`Model "${ARGS.model}" is not installed (installed: ${installed.join(", ") || "none"}). Not downloading anything; pass --model <installed name>.`);
  const t = Date.now();
  const test = await chat(model, [{ role: "system", content: "Reply with JSON only." }, { role: "user", content: 'Return {"ok": true, "word": "ready"}.' }],
    { type: "object", properties: { ok: { type: "boolean" }, word: { type: "string" } }, required: ["ok", "word"] }, 0);
  let parsed: { ok?: unknown };
  try { parsed = JSON.parse(test.message?.content ?? ""); } catch { throw new Error(`Test request did not return valid JSON: ${String(test.message?.content).slice(0, 200)}`); }
  if (parsed.ok !== true) throw new Error(`Test request returned unexpected JSON: ${JSON.stringify(parsed).slice(0, 200)}`);
  return { ollamaVersion: version.version, model, requested: ARGS.model, installed, testMs: Date.now() - t };
}

// ─── MongoDB (read-only) ───────────────────────────────────────────────────
const env = parseEnv(readFileSync(join(PAPERS, ".env.local"), "utf8")) as Record<string, string>;
if (!env.MONGODB_URI) throw new Error("MONGODB_URI missing from papers/.env.local");
const DB_NAME = env.MONGODB_DB || (/^mongodb(\+srv)?:\/\/[^/]+\/[^/?]+/.test(env.MONGODB_URI) ? undefined : "pcmb");
const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 15000, readPreference: "secondaryPreferred", retryWrites: false, appName: "crosswalk-ollama-readonly" });
/** Only find and aggregate (without $out/$merge) are reachable through this wrapper. */
const readOnly = (name: string) => {
  const c = client.db(DB_NAME).collection(name);
  return {
    find: (q: object, o: object = {}) => c.find(q, { maxTimeMS: 60000, ...o }),
    aggregate: (p: object[]) => {
      for (const st of p) for (const k of Object.keys(st)) if (k === "$out" || k === "$merge") throw new Error(`write stage refused: ${k}`);
      return c.aggregate(p, { maxTimeMS: 60000 });
    },
  };
};

// ─── per-node input ────────────────────────────────────────────────────────
const textOf = new Map<string, string>(); // sectionId → stored section text (from pcmb.textbooks)
async function loadTextbooks() {
  const books = await readOnly("textbooks").find({}, { projection: { "chapters.code": 1, "chapters.topics.topicNumber": 1, "chapters.topics.content": 1, "chapters.topics.text": 1 } }).toArray();
  for (const b of books) for (const c of b.chapters ?? []) (c.topics ?? []).forEach((t: Record<string, string>, i: number) => {
    textOf.set(`${b._id}:${c.code}:${t.topicNumber || i}`, String((t.content ?? "").trim() ? t.content : t.text ?? ""));
  });
}

async function questionsFor(node: VcNode) {
  const match = { bankCopy: { $ne: true }, examCategory: "JEE/NEET", standard: node.standard, subject: node.subject, chapter: node.chapter, topic: node.topic === "" ? { $in: ["", null] } : node.topic };
  const rows = await readOnly("questions").aggregate([
    { $match: match }, { $sort: { _id: 1 } },
    { $project: { _id: 0, id: { $toString: "$_id" }, answerType: 1, qlen: { $strLenCP: { $ifNull: ["$questionText", ""] } }, elen: { $strLenCP: { $ifNull: ["$explanation", ""] } },
      hasDiagram: { $gt: [{ $size: { $ifNull: ["$diagramUrls", []] } }, 0] }, hasOptions: { $gt: [{ $strLenCP: { $ifNull: ["$optionA", ""] } }, 0] },
      key: { $substrCP: [{ $ifNull: ["$questionText", ""] }, 0, 160] }, flagged: { $gt: [{ $size: { $ifNull: ["$reviewFlags.options", []] } }, 0] } } },
  ]).toArray() as unknown as QuestionMeta[];
  const pick = selectQuestions(rows, ARGS.questions);
  const { ObjectId } = require("mongodb") as typeof import("mongodb");
  const docs = await readOnly("questions").find({ _id: { $in: pick.ids.map((id) => new ObjectId(id)) } },
    { projection: { questionText: 1, optionA: 1, optionB: 1, optionC: 1, optionD: 1, correctAnswer: 1, answerType: 1, explanation: 1, source: 1, sourceQuestionId: 1, diagramUrls: 1 } }).toArray();
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const questions = pick.ids.map((id, i) => {
    const d = byId.get(id)!;
    const c = pick.chosen[i];
    return {
      prompt: { label: `Q${i + 1}`, answerType: String(d.answerType ?? ""), source: cleanText(d.source), text: clip(cleanText(d.questionText), 450),
        options: Object.fromEntries((["A", "B", "C", "D"] as const).map((k) => [k, clip(cleanText(d[`option${k}`]), 110)])), answer: clip(cleanText(d.correctAnswer), 60),
        explanation: clip(cleanText(d.explanation), 380), hasDiagram: (d.diagramUrls ?? []).length > 0 } satisfies PromptQuestion,
      // The lean prompt shows no options, so an MCQ answer is given as its option text.
      answerText: clip(/^[A-D]$/i.test(cleanText(d.correctAnswer)) ? `${cleanText(d.correctAnswer).toUpperCase()}) ${cleanText(d[`option${cleanText(d.correctAnswer).toUpperCase()}`])}` : cleanText(d.correctAnswer), 100),
      ref: { label: `Q${i + 1}`, questionId: id, sourceQuestionId: d.sourceQuestionId ?? null, source: cleanText(d.source), answerType: d.answerType, tier: c.tier, position: c.position },
    };
  });
  return { questions, selection: { method: pick.method, totalQuestions: pick.totalQuestions, uniqueQuestions: pick.uniqueQuestions } };
}

const pagesOf = (s: Section) => {
  const p = s.pages ?? {};
  if (p.start) return `${p.start}–${p.end}`;
  return p.range ?? s.pdfMatch?.pages ?? null;
};
const BLOCK_REASON = (s: Section) => (s.inDatabase && s.qualityGrade !== "unusable" && !s.appRetrievable ? "fails the app's own text check, so it cannot ground an explanation" : s.inDatabase ? `stored text unreliable: ${s.qualityIssues.filter((i) => !["not_retrievable_by_app", "notation_or_glyph_loss", "exercise_only"].includes(i)).join(", ")}` : "heading exists in the PDF but no text is stored");

/** Eligible passages (usable text) and blocked ones, from the audit's candidates; topped up from the matched NCERT chapter when fewer than 3 are usable. */
function candidatesFor(node: VcNode, terms: string[]) {
  const rows = (rowsByNode.get(node.nodeId) ?? []).filter((r) => r.sectionId).sort((a, b) => b.score - a.score);
  const eligible: { s: Section; row: CandRow | null }[] = [], blocked: { s: Section; row: CandRow }[] = [];
  for (const row of rows) {
    const s = sectionById.get(row.sectionId!);
    if (!s || eligible.some((e) => e.s.sectionId === s.sectionId) || blocked.some((b) => b.s.sectionId === s.sectionId)) continue;
    if (!s.inDatabase || s.qualityGrade === "unusable" || !textOf.get(s.sectionId)?.trim() || (PROFILE === "lean" && !s.appRetrievable)) blocked.push({ s, row });
    else if (eligible.length < ARGS.maxCandidates) eligible.push({ s, row });
  }
  const chapter = node.bestNcertChapter;
  if (eligible.length < MIN_CANDIDATES && chapter?.code && chapter.score >= 0.75) {
    const want = new Set(terms);
    const extra = sections
      .filter((s) => s.chapterCode === chapter.code && s.inDatabase && s.qualityGrade !== "unusable" && textOf.get(s.sectionId)?.trim() && (PROFILE !== "lean" || s.appRetrievable)
        && !eligible.some((e) => e.s.sectionId === s.sectionId) && !blocked.some((b) => b.s.sectionId === s.sectionId))
      .map((s) => ({ s, hits: new Set(keyTerms(`${s.section} ${textOf.get(s.sectionId)!.slice(0, 3000)}`).filter((w) => want.has(w))).size }))
      .sort((a, b) => b.hits - a.hits || String(a.s.sectionNumber).localeCompare(String(b.s.sectionNumber), undefined, { numeric: true }));
    for (const x of extra) { if (eligible.length >= MIN_CANDIDATES || x.hits === 0) break; eligible.push({ s: x.s, row: null }); }
  }
  return { eligible, blocked: blocked.slice(0, 3) };
}

function buildInput(node: VcNode, qs: Awaited<ReturnType<typeof questionsFor>>, cands: ReturnType<typeof candidatesFor>, terms: string[], passageChars: number) {
  const candidates: PromptCandidate[] = cands.eligible.map(({ s, row }, i) => ({
    label: `S${i + 1}`, volume: s.volume, chapterCode: s.chapterCode, chapterNumber: s.chapterNumber ?? null, chapter: s.chapter, sectionNumber: String(s.sectionNumber), section: s.section,
    standard: s.standard, pages: pagesOf(s), auditStatus: row?.status ?? null, auditScore: row?.score ?? null, nameScore: row?.components?.name ?? null, qualityGrade: s.qualityGrade,
    qualityWarnings: s.qualityIssues.filter((x) => x !== "not_retrievable_by_app"), passage: excerptPassage(textOf.get(s.sectionId)!, terms, passageChars),
  }));
  const blocked: PromptBlocked[] = cands.blocked.map(({ s }, i) => ({ label: `B${i + 1}`, chapterCode: s.chapterCode, sectionNumber: String(s.sectionNumber), section: s.section, reason: BLOCK_REASON(s) }));
  const pnode = { subject: node.subject, standard: node.standard, chapter: node.chapter, topic: node.topic, programs: node.programs };
  const user = PROFILE === "lean" ? buildLeanPrompt(pnode, qs.questions.map((q) => ({ ...q.prompt, answer: q.answerText })), candidates)
    : buildUserPrompt(pnode, qs.questions.map((q) => q.prompt), candidates, blocked);
  return { candidates, blocked, user, estTokens: Math.ceil((SYSTEM.length + user.length) / 3) };
}

const SYSTEM = PROFILE === "lean" ? LEAN_SYSTEM_PROMPT : SYSTEM_PROMPT;

// ─── one node ──────────────────────────────────────────────────────────────
let resolvedModel = ARGS.model;
async function processNode(node: VcNode): Promise<DecisionRecord> {
  const started = Date.now();
  const qs = await questionsFor(node);
  const terms = [...new Set([...keyTerms(node.topic), ...keyTerms(node.chapterPart ?? ""), ...topTerms(qs.questions.map((q) => `${q.prompt.text} ${q.prompt.explanation}`), 12)])];
  const cands = candidatesFor(node, terms);
  // Shrink passage excerpts (never below 900 characters) until the prompt fits the context window.
  let passageChars = ARGS.passageChars, input = buildInput(node, qs, cands, terms, passageChars);
  while (input.estTokens > PROMPT_TOKEN_BUDGET && passageChars > 900) { passageChars = Math.max(900, Math.floor(passageChars * 0.8)); input = buildInput(node, qs, cands, terms, passageChars); }
  const sectionMeta = (s: Section) => ({ sectionId: s.sectionId, bookId: s.bookId, volume: s.volume, chapterCode: s.chapterCode, chapterNumber: s.chapterNumber, chapter: s.chapter, sectionNumber: s.sectionNumber, section: s.section });
  const base = {
    schemaVersion: 1, profile: PROFILE, nodeId: node.nodeId, appNodeIds: node.appNodeIds,
    vedclassesNode: { subject: node.subject, standard: node.standard, examCategory: node.examCategory, programs: node.programs, chapter: node.chapter, topic: node.topic, questionCount: node.questionCount },
    auditBestStatus: bestStatus.get(node.nodeId) ?? null,
    input: {
      questions: qs.questions.map((q) => q.ref), questionSelection: qs.selection,
      candidates: input.candidates.map((c, i) => { const { s, row } = cands.eligible[i]; return { label: c.label, ...sectionMeta(s), source: row ? "audit-candidate" : "chapter-supplement", auditStatus: row?.status ?? null, auditScore: row?.score ?? null, auditComponents: row?.components ?? null, qualityGrade: s.qualityGrade, qualityIssues: s.qualityIssues, pages: pagesOf(s), passage: { truncated: c.passage.truncated, originalChars: c.passage.originalChars, sentChars: c.passage.sentChars } }; }),
      blocked: input.blocked.map((b, i) => ({ label: b.label, ...sectionMeta(cands.blocked[i].s), auditStatus: cands.blocked[i].row.status, qualityIssues: cands.blocked[i].s.qualityIssues, reason: b.reason })),
      passageChars, promptChars: SYSTEM.length + input.user.length, estPromptTokens: input.estTokens, overBudget: input.estTokens > PROMPT_TOKEN_BUDGET,
    },
    modelIoFile: `model-io/${node.nodeId.replace(/[^\w-]/g, "_")}.json`,
  };
  const io: Record<string, unknown> = { nodeId: node.nodeId, profile: PROFILE, system: SYSTEM, user: input.user, attempts: [] as unknown[] };
  const save = (rec: DecisionRecord) => { writeFileSync(join(RUN, base.modelIoFile), JSON.stringify({ ...io, passages: Object.fromEntries(input.candidates.map((c) => [c.label, c.passage.text])) }, null, 1)); return rec; };

  // No usable passage: decided here, without the model.
  if (!input.candidates.length) {
    const decision = input.blocked.length ? "blocked_quality" : "no_match";
    return save({ ...base, source: "deterministic", model: null, finalStatus: decision, decision, coverage: input.blocked.length ? "uncertain" : "none", confidence: null,
      requiresHumanReview: true, reviewReasons: [input.blocked.length ? "every candidate section has unreliable stored text" : "no NCERT candidate passed the audit's lexical screening; the model was not asked"],
      matches: [], rejectedCandidates: [], blockedCandidates: base.input.blocked, uncoveredConcepts: [], modelWarnings: [], validation: { errors: [], warnings: [] }, attempts: [], timing: { ms: Date.now() - started }, processedAt: new Date().toISOString() });
  }
  if (ARGS.dryRun) return save({ ...base, source: "dry-run", finalStatus: "dry-run", timing: { ms: Date.now() - started } });

  const labels = input.candidates.map((c) => c.label), qLabels = qs.questions.map((q) => q.ref.label);
  const schema = PROFILE === "lean" ? leanSchema(labels) : responseSchema(labels, qLabels);
  const ctx = { sectionLabels: labels, blockedLabels: input.blocked.map((b) => b.label), questionLabels: qLabels, passages: Object.fromEntries(input.candidates.map((c) => [c.label, c.passage.text])), lean: PROFILE === "lean" };
  const messages = [{ role: "system", content: SYSTEM }, { role: "user", content: input.user }];
  const attempts: Record<string, unknown>[] = [];
  let valid: { value: ValidResponse; warnings: string[] } | null = null, lastErrors: string[] = [];
  for (let attempt = 0; attempt <= ARGS.retries && !valid; attempt++) {
    const t = Date.now();
    let raw = "", errors: string[] = [], warnings: string[] = [], meta: Record<string, unknown> = {};
    try {
      const r = await chat(resolvedModel, messages, schema, attempt);
      raw = String(r.message?.content ?? "");
      meta = { promptTokens: r.prompt_eval_count, outputTokens: r.eval_count, doneReason: r.done_reason, promptMs: Math.round((r.prompt_eval_duration ?? 0) / 1e6), evalMs: Math.round((r.eval_duration ?? 0) / 1e6) };
      if (r.done_reason === "length") errors = [`reply truncated at ${OUTPUT_TOKENS} output tokens`];
      else if (!raw.trim()) errors = ["empty reply"];
      else { const v = validateResponse(raw, ctx); errors = v.errors; warnings = v.warnings; if (!errors.length) valid = { value: v.value!, warnings }; }
    } catch (e) {
      errors = [`request failed: ${(e as Error).message}`];
    }
    attempts.push({ attempt: attempt + 1, ms: Date.now() - t, ...meta, errors });
    (io.attempts as unknown[]).push({ attempt: attempt + 1, raw, errors, warnings, ...meta });
    lastErrors = errors;
    // Retry with the problem named, so the model does not repeat the same reply.
    if (!valid && raw.trim()) messages.push({ role: "assistant", content: clip(raw, 4000) }, { role: "user", content: `That reply was invalid: ${errors.join("; ")}. Reply again with corrected JSON only, using only the supplied labels.` });
  }
  const common = { ...base, source: "ollama", model: resolvedModel, attempts, timing: { ms: Date.now() - started }, processedAt: new Date().toISOString(), blockedCandidates: base.input.blocked };
  if (!valid) return save({ ...common, finalStatus: "error", decision: null, coverage: null, confidence: null, requiresHumanReview: true, reviewReasons: ["no valid model reply after retries"], matches: [], rejectedCandidates: [], uncoveredConcepts: [], modelWarnings: [], validation: { errors: lastErrors, warnings: [] } });

  const v = valid.value;
  const byLabel = new Map(input.candidates.map((c, i) => [c.label, { c, s: cands.eligible[i].s, row: cands.eligible[i].row }]));
  const qByLabel = new Map(qs.questions.map((q) => [q.ref.label, q.ref]));
  const matches = v.matches.map((m) => {
    const { c, s, row } = byLabel.get(m.section)!;
    return { label: m.section, ...sectionMeta(s), pdfPath: s.pdfPath, sourcePdf: s.sourcePdf, pages: pagesOf(s), pdfSection: s.pdfMatch ?? null, coverage: m.coverage,
      conceptsCovered: m.conceptsCovered, conceptsMissing: m.conceptsMissing, evidenceFromTextbook: m.evidence,
      relatedQuestions: m.relatedQuestions.map((l) => ({ label: l, questionId: qByLabel.get(l)!.questionId, sourceQuestionId: qByLabel.get(l)!.sourceQuestionId })),
      reason: m.reason, qualityGrade: s.qualityGrade, qualityWarnings: s.qualityIssues, auditStatus: row?.status ?? null, auditScore: row?.score ?? null, passageTruncated: c.passage.truncated };
  });
  const rejectedCandidates = v.rejected.map((r) => { const hit = byLabel.get(r.section); return { label: r.section, ...(hit ? sectionMeta(hit.s) : {}), reason: r.reason, addedByScript: !!r.addedByScript }; });
  const reasons = reviewReasons(v, valid.warnings, matches.map((m) => m.qualityGrade));
  return save({ ...common, finalStatus: v.decision === "match" || v.decision === "partial_match" ? "proposed" : v.decision, decision: v.decision, coverage: v.coverage, confidence: v.confidence,
    requiresHumanReview: reasons.length > 0, reviewReasons: reasons, matches, rejectedCandidates, uncoveredConcepts: v.uncoveredConcepts, modelWarnings: v.warnings, validation: { errors: [], warnings: valid.warnings } });
}

// ─── reports ───────────────────────────────────────────────────────────────
function writeReports(records: DecisionRecord[], info: Record<string, unknown>) {
  const W = (name: string, obj: unknown) => writeFileSync(join(RUN, name), JSON.stringify(obj, null, 1));
  const meta = { generatedAt: new Date().toISOString(), run: RUN, mode, ...info, note: "Proposals judged by a local model. None is a verified mapping; every link needs human confirmation before use." };
  const real = records.filter((r) => r.finalStatus !== "dry-run");
  const proposed = real.filter((r) => r.finalStatus === "proposed");
  const textbookRef = (m: Record<string, any>) => ({ collection: "pcmb.textbooks", bookId: m.bookId, chapterCode: m.chapterCode, sectionNumber: m.sectionNumber, sectionId: m.sectionId, pdfPath: m.pdfPath, sourcePdf: m.sourcePdf, pages: m.pages, pdfSection: m.pdfSection });
  W("proposed-crosswalk.json", { meta, links: proposed.map((r) => ({
    nodeId: r.nodeId, appNodeIds: r.appNodeIds, vedclassesNode: r.vedclassesNode, decision: r.decision, coverage: r.coverage, confidence: r.confidence, requiresHumanReview: r.requiresHumanReview, reviewReasons: r.reviewReasons,
    sections: r.matches.map((m: Record<string, any>) => ({ ...m, textbookRef: textbookRef(m) })), rejectedCandidates: r.rejectedCandidates, uncoveredConcepts: r.uncoveredConcepts, modelWarnings: r.modelWarnings, auditBestStatus: r.auditBestStatus, model: r.model })) });
  const csvCell = (v: unknown) => { const s = v == null ? "" : typeof v === "string" ? v : JSON.stringify(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const cols = ["nodeId", "subject", "standard", "chapter", "topic", "decision", "nodeCoverage", "confidence", "requiresHumanReview", "sectionId", "volume", "chapterCode", "chapterNumber", "ncertChapter", "sectionNumber", "section", "pages", "sectionCoverage", "conceptsCovered", "conceptsMissing", "evidence", "evidenceVerified", "relatedQuestionIds", "reason", "qualityGrade", "qualityWarnings", "auditStatus", "auditScore", "reviewReasons"];
  const lines = [cols.join(",")];
  for (const r of proposed) for (const m of r.matches) lines.push([r.nodeId, r.vedclassesNode.subject, r.vedclassesNode.standard, r.vedclassesNode.chapter, r.vedclassesNode.topic, r.decision, r.coverage, r.confidence, r.requiresHumanReview,
    m.sectionId, m.volume, m.chapterCode, m.chapterNumber, m.chapter, m.sectionNumber, m.section, m.pages, m.coverage, m.conceptsCovered.join("; "), m.conceptsMissing.join("; "),
    m.evidenceFromTextbook.map((e: { quote: string }) => e.quote).join(" | "), m.evidenceFromTextbook.every((e: { verified: boolean }) => e.verified), m.relatedQuestions.map((q: { questionId: string }) => q.questionId).join(" "),
    m.reason, m.qualityGrade, m.qualityWarnings.join("|"), m.auditStatus, m.auditScore, r.reviewReasons.join(" | ")].map(csvCell).join(","));
  writeFileSync(join(RUN, "proposed-crosswalk.csv"), "\uFEFF" + lines.join("\n"));
  W("unmatched-nodes.json", { meta, nodes: real.filter((r) => r.finalStatus === "no_match").map((r) => ({ nodeId: r.nodeId, vedclassesNode: r.vedclassesNode, source: r.source, confidence: r.confidence, auditBestStatus: r.auditBestStatus, uncoveredConcepts: r.uncoveredConcepts, rejectedCandidates: r.rejectedCandidates, blockedCandidates: r.blockedCandidates, reviewReasons: r.reviewReasons })) });
  // The review export carries the exact passage excerpts the model read, from each node's model-io file.
  W("manual-review.json", { meta, nodes: real.filter((r) => r.requiresHumanReview && r.finalStatus !== "error").map((r) => {
    let passages: Record<string, string> = {};
    try { passages = readJson(join(RUN, r.modelIoFile)).passages ?? {}; } catch { try { passages = readJson(join(String(r.carriedFrom), r.modelIoFile)).passages ?? {}; } catch { /* reference only */ } }
    return { nodeId: r.nodeId, vedclassesNode: r.vedclassesNode, finalStatus: r.finalStatus, decision: r.decision, coverage: r.coverage, confidence: r.confidence, reviewReasons: r.reviewReasons, matches: r.matches, rejectedCandidates: r.rejectedCandidates,
      blockedCandidates: r.blockedCandidates, questions: r.input.questions, candidatesShown: r.input.candidates.map((c: Record<string, any>) => ({ ...c, passageSent: passages[c.label] ?? null })), modelIoFile: r.modelIoFile };
  }) });
  const blocked = new Map<string, Record<string, any>>();
  for (const r of real) for (const b of r.blockedCandidates ?? []) {
    const e = blocked.get(b.sectionId) ?? { ...b, label: undefined, nodes: [] as unknown[] };
    e.nodes.push({ nodeId: r.nodeId, chapter: r.vedclassesNode.chapter, topic: r.vedclassesNode.topic, auditStatus: b.auditStatus });
    blocked.set(b.sectionId, e);
  }
  W("blocked-textbook-sections.json", { meta, sections: [...blocked.values()].sort((a, b) => b.nodes.length - a.nodes.length) });
  W("processing-errors.json", { meta, errors: real.filter((r) => r.finalStatus === "error").map((r) => ({ nodeId: r.nodeId, vedclassesNode: r.vedclassesNode, attempts: r.attempts, errors: r.validation?.errors, modelIoFile: r.modelIoFile })) });
  writeFileSync(join(RUN, "run-summary.md"), summary(records, info));
}

function summary(records: DecisionRecord[], info: Record<string, any>) {
  const real = records.filter((r) => r.finalStatus !== "dry-run");
  const tally = (xs: unknown[]) => xs.reduce<Record<string, number>>((t, x) => ((t[String(x)] = (t[String(x)] ?? 0) + 1), t), {});
  const table = (t: Record<string, number>) => Object.entries(t).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} |`).join("\n");
  const fresh = real.filter((r) => !r.carriedFrom && r.source === "ollama");
  const ms = fresh.map((r) => r.timing.ms).sort((a, b) => a - b);
  const med = (xs: number[]) => (xs.length ? xs[Math.floor(xs.length / 2)] : 0);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const promptTok = fresh.flatMap((r) => r.attempts.map((a: Record<string, number>) => a.promptTokens ?? 0)), outTok = fresh.flatMap((r) => r.attempts.map((a: Record<string, number>) => a.outputTokens ?? 0));
  const statuses = ["proposed", "no_match", "needs_review", "blocked_quality", "error"];
  const cross: Record<string, Record<string, number>> = {};
  for (const r of real) (cross[r.auditBestStatus ?? "none"] ??= {})[r.finalStatus] = ((cross[r.auditBestStatus ?? "none"] ?? {})[r.finalStatus] ?? 0) + 1;
  const subj: Record<string, Record<string, number>> = {};
  for (const r of real) (subj[r.vedclassesNode.subject] ??= {})[r.finalStatus] = ((subj[r.vedclassesNode.subject] ?? {})[r.finalStatus] ?? 0) + 1;
  const warn = tally(real.flatMap((r) => (r.validation?.warnings ?? []).map((w: string) => w.replace(/S\d+|Q\d+/g, "#"))));
  const examples = real.filter((r) => r.finalStatus === "proposed").slice(0, 12).map((r) => `- ${r.vedclassesNode.subject} ${r.vedclassesNode.standard} · ${r.vedclassesNode.chapter} · **${r.vedclassesNode.topic}** → ${r.matches.map((m: Record<string, any>) => `${m.chapterCode} ${m.sectionNumber} ${m.section} (${m.coverage})`).join("; ")} — ${r.decision}, ${r.confidence}`);
  const L = [
    `# Vedclasses ↔ NCERT crosswalk (local model) — run summary`, "",
    `Run \`${RUN}\` · mode **${mode}**${ARGS.dryRun ? " (dry run)" : ""} · generated ${new Date().toISOString()}`, "",
    `Profile **${PROFILE}**. Model: \`${info.model ?? "n/a"}\` via ${ARGS.ollama} (Ollama ${info.ollamaVersion ?? "n/a"}), think=false, temperature 0 (0.2 on retries), num_ctx ${ARGS.numCtx}, num_predict ${OUTPUT_TOKENS}, concurrency 1.`,
    `Inputs: audit \`${ARGS.auditDir}\`; pcmb.questions and pcmb.textbooks read-only. Per node: ${ARGS.questions} questions, up to ${ARGS.maxCandidates} eligible passages (≤ ${ARGS.passageChars} characters each), up to 3 blocked sections shown as unselectable.`, "",
    "> These are model proposals, not verified mappings. `confidence` is the model's own label, not a probability.", "",
    "## Counts", "", `Records: ${real.length} (carried over from earlier runs: ${real.filter((r) => r.carriedFrom).length}; decided without the model: ${real.filter((r) => r.source === "deterministic").length}).`, "",
    "| Final status | Nodes |", "|---|---|", table(tally(real.map((r) => r.finalStatus))), "",
    "| Model decision | Nodes |", "|---|---|", table(tally(real.filter((r) => r.source === "ollama").map((r) => r.decision))), "",
    "| Confidence | Nodes |", "|---|---|", table(tally(real.filter((r) => r.source === "ollama").map((r) => r.confidence))), "",
    `Nodes flagged for human review: ${real.filter((r) => r.requiresHumanReview).length}. Proposed links (node × section): ${sum(real.filter((r) => r.finalStatus === "proposed").map((r) => r.matches.length))}; full ${sum(real.map((r) => (r.matches ?? []).filter((m: Record<string, string>) => m.coverage === "full").length))}, partial ${sum(real.map((r) => (r.matches ?? []).filter((m: Record<string, string>) => m.coverage === "partial").length))}. Nodes with several sections: ${real.filter((r) => (r.matches ?? []).length > 1).length}.`, "",
    "## By audit best status (rows) and final status (columns)", "", `| Audit status | ${statuses.join(" | ")} |`, `|---|${statuses.map(() => "---").join("|")}|`,
    ...Object.entries(cross).map(([k, v]) => `| ${k} | ${statuses.map((s) => v[s] ?? 0).join(" | ")} |`), "",
    "## By subject", "", `| Subject | ${statuses.join(" | ")} |`, `|---|${statuses.map(() => "---").join("|")}|`, ...Object.entries(subj).map(([k, v]) => `| ${k} | ${statuses.map((s) => v[s] ?? 0).join(" | ")} |`), "",
    "## Validation warnings (soft; node sent to review)", "", Object.keys(warn).length ? `| Warning | Count |\n|---|---|\n${table(warn)}` : "None.", "",
    "## Model input sizes", "",
    (() => {
      const withInput = records.filter((r) => r.input && !r.carriedFrom);
      const est = withInput.map((r) => r.input.estPromptTokens).sort((a, b) => a - b);
      const cands = withInput.flatMap((r) => r.input.candidates);
      return `Nodes prepared in this run: ${withInput.length}. Estimated prompt tokens (characters/3) median ${med(est)}, max ${est.at(-1) ?? 0}; over budget: ${withInput.filter((r) => r.input.overBudget).length}. ` +
        `Eligible passages shown: ${cands.length} (truncated to an excerpt: ${cands.filter((c: Record<string, any>) => c.passage.truncated).length}; added from the same NCERT chapter: ${cands.filter((c: Record<string, any>) => c.source === "chapter-supplement").length}). ` +
        `Blocked sections shown as unselectable: ${withInput.reduce((n, r) => n + r.input.blocked.length, 0)}. Nodes with no eligible passage: ${withInput.filter((r) => !r.input.candidates.length).length}. Questions per node: ${tally(withInput.map((r) => r.input.questions.length)) && JSON.stringify(tally(withInput.map((r) => r.input.questions.length)))}.`;
    })(), "",
    "## Processing time (this run's model calls)", "",
    `Nodes sent to the model in this run: ${fresh.length}. Total ${(sum(ms) / 60000).toFixed(1)} min; median ${(med(ms) / 1000).toFixed(0)} s, max ${((ms.at(-1) ?? 0) / 1000).toFixed(0)} s per node. Attempts: ${sum(fresh.map((r) => r.attempts.length))} (retries ${sum(fresh.map((r) => r.attempts.length - 1))}). Prompt tokens median ${med([...promptTok].sort((a, b) => a - b))}; output tokens median ${med([...outTok].sort((a, b) => a - b))}.`,
    fresh.length ? `Estimated time for all 1,126 nodes at this median: ~${((med(ms) * 1126) / 3600000).toFixed(0)} h (estimate; deterministic nodes are faster).` : "", "",
    "## Examples of proposals (first 12)", "", ...(examples.length ? examples : ["None."]), "",
    "## Files", "", "`ai-crosswalk-decisions.jsonl` (one validated record per node, the checkpoint), `proposed-crosswalk.json/.csv`, `unmatched-nodes.json`, `manual-review.json` (includes the passage excerpts the model read), `blocked-textbook-sections.json`, `processing-errors.json`, `run-config.json`, `model-io/` (exact prompts and raw replies per node).", "",
  ];
  return L.join("\n");
}

// ─── main ──────────────────────────────────────────────────────────────────
const config: Record<string, any> = { createdAt: new Date().toISOString(), mode, args: { ...ARGS, timeoutMs: ARGS.timeoutMs }, auditDir: ARGS.auditDir, resumedFrom: prior?.dir ?? null, carried: carried.length,
  selection: selection.map((n) => n.nodeId), selectionDetail: selection.map((n) => ({ nodeId: n.nodeId, subject: n.subject, standard: n.standard, chapter: n.chapter, topic: n.topic, auditBestStatus: bestStatus.get(n.nodeId) })) };
let info: Record<string, any> = {};
if (!ARGS.dryRun && todo.length) {
  info = await preflight();
  resolvedModel = info.model;
  log(`Ollama ${info.ollamaVersion} reachable; model ${info.model}${info.model !== ARGS.model ? ` (resolved from "${ARGS.model}")` : ""}; JSON test ok in ${(info.testMs / 1000).toFixed(1)} s.`);
} else if (prior?.config.ollama) info = prior.config.ollama;
config.ollama = info;
writeFileSync(join(RUN, "run-config.json"), JSON.stringify(config, null, 1));

let stopping = false;
process.on("SIGINT", () => { if (stopping) process.exit(130); stopping = true; log("Stopping after the current node (Ctrl+C again to quit at once)…"); });
try {
  if (todo.length) {
    await client.connect();
    await loadTextbooks();
    // A dropped network or database connection is retried with waits; if it persists, the run stops cleanly
    // (reports written) so --resume latest can continue. Only the error type is logged, never a host.
    const WAITS = [30, 90, 180];
    nodes: for (const [i, node] of todo.entries()) {
      if (stopping) break;
      let rec: DecisionRecord | undefined;
      for (let attempt = 0; !rec; attempt++) {
        try {
          rec = await processNode(node);
        } catch (e) {
          const err = e as { name?: string; code?: string; cause?: { code?: string } };
          const kind = [err.name, err.code ?? err.cause?.code].filter(Boolean).join(" ");
          if (attempt >= WAITS.length || stopping) { log(`Stopping at node ${i + 1}: ${kind || "error"} persists. Completed nodes are saved; continue with --resume latest.`); break nodes; }
          log(`[${i + 1}/${todo.length}] ${kind || "error"} (network or database); retrying this node in ${WAITS[attempt]} s…`);
          await new Promise((r) => setTimeout(r, WAITS[attempt] * 1000));
        }
      }
      appendFileSync(DECISIONS_FILE, JSON.stringify(rec) + "\n");
      log(`[${i + 1}/${todo.length}] ${node.subject} ${node.standard} | ${clip(node.topic, 50)} → ${rec.finalStatus}${rec.coverage ? `/${rec.coverage}` : ""}${rec.confidence ? ` (${rec.confidence})` : ""}${rec.matches?.length ? ` ${rec.matches.length} section(s)` : ""} | ${(rec.timing.ms / 1000).toFixed(0)} s | ~${rec.input.estPromptTokens} prompt tokens`);
    }
  }
} finally {
  await client.close().catch(() => {});
  const records = readJsonl(DECISIONS_FILE);
  writeReports(records, info);
  log(`Wrote reports to ${RUN} (${records.length} records).`);
}
