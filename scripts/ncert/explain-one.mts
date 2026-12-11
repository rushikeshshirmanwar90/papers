// One real explanation through the local Ollama model, grounded on live evidence passages (read-only DB).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parseEnv } from "node:util";
const env = parseEnv(readFileSync(new URL("../../.env.local", import.meta.url), "utf8")) as Record<string, string>;
process.env.MONGODB_URI ||= env.MONGODB_URI;
for (const k of ["AI_LEARNING_OLLAMA_MODEL", "AI_LEARNING_OLLAMA_URL"]) if (env[k]) process.env[k] ||= env[k]; // as the app loads them
const { explanationEvidence, readNodeId } = await import("../../src/lib/syllabus-mapping/resolve");
const { passageContext } = await import("../../src/lib/ai-learning/textbook-context");
const { explain } = await import("../../src/lib/ai-learning/explain");
const { MongoClient } = createRequire(new URL("../../package.json", import.meta.url))("mongodb");
const client = new MongoClient(env.MONGODB_URI, { readPreference: "secondaryPreferred", retryWrites: false, appName: "explain-live-one-readonly" });
await client.connect();
const db = client.db(env.MONGODB_DB || "pcmb");
const [program, subject, standard, chapter, topic] = process.argv.slice(2);
const parsed = readNodeId(JSON.stringify([`unversioned:${program}`, subject, standard, chapter, topic, ""]));
if (parsed.status !== "ok") throw new Error(parsed.status);
const found = await explanationEvidence(db, parsed.node);
const ctx = found ? passageContext(found.passages as never, found.facts) : null;
console.log("facts:", JSON.stringify(ctx?.facts));
await client.close();
const started = Date.now();
const out = await explain("live-check", { title: topic, subject, chapter, topic, standard: `${standard}th`, exam: program, understanding: null }, "simpler", ctx);
console.log(JSON.stringify({ seconds: Math.round((Date.now() - started) / 1000), grounded: out.grounded, source: out.source, related: out.related }, null, 1));
console.log("\n" + out.text);
