// Quest AI evaluation and measurement (plan Phase 0 and Phase 6).
//
//   cd papers
//   npm run quest-ai:eval                      run the whole set against the configured Ollama model
//   npm run quest-ai:eval -- --only topics     or --only questions
//   npm run quest-ai:eval -- --limit 3         a quick check (measures seconds per generation)
//   npm run quest-ai:eval -- --only questions --show   also print the model's raw reply for every refused question
//   npm run quest-ai:eval -- --count-topics    how many syllabus topics there are to pre-generate (reads MongoDB)
//
// On the server (bundled by scripts/build-worker.mjs): docker compose exec worker node dist/quest-ai-eval.mjs --limit 3
// Settings come from .env.local or .env (env.ts).
//
// Uses the app's own prompts and checks (explain.ts, question-explain.ts) with general (ungrounded)
// topic explanations, so it needs only Ollama, not the NCERT store. Nothing is written to MongoDB.
// Writes a report to ../reports/quest-ai-eval/<time>.json, beside the repository (in the Docker image, which
// can't keep files, the report is printed instead). Run it before a prompt
// version or model goes live: every question must agree with its answer key, and the key-point
// hit rate should not drop.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import evalSet from "../../data/quest-ai/eval-set.json";
import { loadEnv } from "./env";

loadEnv(["MONGODB_URI", "MONGODB_DB", "AI_LEARNING_OLLAMA_MODEL", "AI_LEARNING_OLLAMA_URL", "AI_LEARNING_OLLAMA_THREADS"]);
process.env.MONGODB_URI ||= "mongodb://127.0.0.1:1/unused"; // the app's modules check it at import

const argv = process.argv.slice(2);
const opt = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const LIMIT = opt("--limit") ? Number(opt("--limit")) : Infinity;
const ONLY = opt("--only");
const SHOW = argv.includes("--show"); // print the raw reply of every refused question

if (argv.includes("--count-topics")) {
  const { MongoClient } = await import("mongodb");
  const client = new MongoClient(process.env.MONGODB_URI!, { appName: "quest-ai-eval" });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || "pcmb");
  const rows = await db.collection("ai_syllabus_mappings").find({ kind: "mapping", "data.layer": "topic-evidence", "data.scope": "in-syllabus" }, { projection: { identity: 1, "data.confidence": 1 } }).toArray();
  const nodes = new Set(rows.map((r) => String(r.identity)));
  const grounded = new Set(rows.filter((r) => ["high", "medium", "chapter-summary"].includes((r.data as { confidence?: string })?.confidence ?? "")).map((r) => String(r.identity)));
  const stored = await db.collection("ai_topic_explanations").countDocuments({ hiddenAt: null });
  console.log(`Syllabus topics with evidence: ${nodes.size} (${grounded.size} grounded).`);
  console.log(`Pre-generation (2 recipes each): ${nodes.size * 2} explanations. Already stored (any recipe): ${stored}.`);
  await client.close();
  process.exit(0);
}

const model = process.env.AI_LEARNING_OLLAMA_MODEL;
if (!model) throw new Error("Set AI_LEARNING_OLLAMA_MODEL (in .env) to an installed Ollama model.");
const { buildPrompt, cleanOutput, ollamaGenerate } = await import("../../src/lib/ai-learning/explain");
const { buildQuestionPrompt, checkQuestionReply } = await import("../../src/lib/quest-ai/question-explain");
type Set = { topics: Record<string, any>[]; questions: Record<string, any>[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
const set = evalSet as unknown as Set;

const has = (text: string, any: string[]) => any.some((w) => text.toLowerCase().includes(w.toLowerCase()));
const TOKENS: Record<string, number> = { simpler: 460, example: 420, detailed: 560 };
const results: Record<string, unknown>[] = [];
let n = 0;

for (const t of ONLY === "questions" ? [] : set.topics) {
  if (n++ >= LIMIT) break;
  const area = { key: t.id, exam: t.exam, standard: t.standard, title: t.topic, subject: t.subject, chapter: t.chapter, topic: t.topic, understanding: { name: t.level } };
  const started = performance.now();
  const reply = await ollamaGenerate(buildPrompt(area, t.mode, null), TOKENS[t.mode]).catch((e: Error) => ({ response: "", truncated: false, error: e.message || "failed" }));
  const failed = "error" in reply ? reply.error : null; // the model didn't answer: not a measurement
  const seconds = Math.round((performance.now() - started) / 100) / 10;
  const { text, sections } = cleanOutput(reply.response, reply.truncated);
  const hits = (t.keyPoints as string[][]).filter((k) => has(text, k)).length;
  results.push({ kind: "topic", id: t.id, seconds, failed, truncated: reply.truncated, sections: sections.length, keyPoints: `${hits}/${t.keyPoints.length}`, ok: !!text && hits === t.keyPoints.length });
  console.log(failed ? `${t.id} ${t.topic}: FAILED after ${seconds}s (${failed})` : `${t.id} ${t.topic} (${t.level}, ${t.mode}): ${seconds}s, key points ${hits}/${t.keyPoints.length}${reply.truncated ? ", cut off" : ""}`);
}
for (const q of ONLY === "topics" ? [] : set.questions) {
  if (n++ >= LIMIT) break;
  const started = performance.now();
  const reply = await ollamaGenerate(buildQuestionPrompt(q as never), 560).catch((e: Error) => ({ response: "", truncated: false, error: e.message || "failed" }));
  const failed = "error" in reply ? reply.error : null; // the model didn't answer: not a measurement
  const seconds = Math.round((performance.now() - started) / 100) / 10;
  const { text, sections } = cleanOutput(reply.response, reply.truncated);
  const check = checkQuestionReply(q as never, sections);
  const hits = (q.keyPoints as string[][]).filter((k) => has(text, k)).length;
  results.push({ kind: "question", id: q.id, seconds, failed, agreesWithKey: check.ok, reason: check.ok ? null : check.reason, keyPoints: `${hits}/${q.keyPoints.length}`, ok: check.ok && hits === q.keyPoints.length });
  console.log(failed ? `${q.id} ${q.topic}: FAILED after ${seconds}s (${failed})` : `${q.id} ${q.topic}: ${seconds}s, ${check.ok ? "agrees with the key" : `REFUSED (${check.reason})`}, key points ${hits}/${q.keyPoints.length}`);
  if (SHOW && (failed || !check.ok)) console.log(`----- raw reply for ${q.id} -----\n${reply.response || "(none)"}\n-----`);
}

const secs = results.filter((r) => !r.failed).map((r) => r.seconds as number).filter((s) => s > 0).sort((a, b) => a - b);
const summary = {
  model,
  at: new Date().toISOString(),
  items: results.length,
  passed: results.filter((r) => r.ok).length,
  failed: results.filter((r) => r.failed).length,
  questionsAgreeingWithKey: `${results.filter((r) => r.kind === "question" && r.agreesWithKey).length}/${results.filter((r) => r.kind === "question").length}`,
  secondsPerGeneration: secs.length ? { median: secs[Math.floor(secs.length / 2)], max: secs.at(-1), perHour: Math.round(3600 / secs[Math.floor(secs.length / 2)]) } : null,
};
console.log("\n", summary);
const report = JSON.stringify({ summary, results }, null, 1);
const dir = resolve("..", "reports", "quest-ai-eval");
const file = join(dir, `${summary.at.replace(/[:.]/g, "-")}.json`);
try {
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, report);
  console.log(`Report: ${file}`);
} catch {
  console.log(`Report (couldn't be saved to ${dir}, copy it from here):\n${report}`);
}
