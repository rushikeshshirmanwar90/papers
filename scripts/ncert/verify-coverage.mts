/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from generated run files and MongoDB documents */
// Read-only: (1) a stored explanation is served through the app's path without the model; (2) what every syllabus topic gets today.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parseEnv } from "node:util";
const env = parseEnv(readFileSync(new URL("../../.env.local", import.meta.url), "utf8")) as Record<string, string>;
for (const k of ["MONGODB_URI", "AI_LEARNING_OLLAMA_MODEL", "AI_LEARNING_OLLAMA_URL"]) if (env[k]) process.env[k] ||= env[k];
const { explanationEvidence, explanationSections, readNodeId } = await import("../../src/lib/syllabus-mapping/resolve");
const { passageContext } = await import("../../src/lib/ai-learning/textbook-context");
const { explain } = await import("../../src/lib/ai-learning/explain");
const { MongoClient } = createRequire(new URL("../../package.json", import.meta.url))("mongodb");
const client = new MongoClient(env.MONGODB_URI, { readPreference: "secondaryPreferred", retryWrites: false, appName: "coverage-check-readonly" });
await client.connect();
const db = client.db(env.MONGODB_DB || "pcmb");

// (1) Alkene was explained in the pilot: it must come back from the store, with a model that must not be called.
const parsed = readNodeId(JSON.stringify(["unversioned:JEE", "Chemistry", "11", "Hydrocarbons", "Alkene", ""]));
if (parsed.status !== "ok") throw new Error(parsed.status);
const found = await explanationEvidence(db, parsed.node);
const ctx = passageContext(found!.passages, found!.facts);
const noModel = (async () => { throw new Error("model called"); }) as typeof fetch;
const t0 = Date.now();
const out = await explain("check", { title: "Alkene", subject: "Chemistry", chapter: "Hydrocarbons", topic: "Alkene", standard: "11th", exam: "JEE", understanding: { name: "Developing" } }, "simpler", ctx, noModel, db);
console.log(`stored explanation served in ${Date.now() - t0} ms without the model: ${out.text.slice(0, 80)}…`);
console.log(`explanations stored: ${await db.collection("ai_topic_explanations").countDocuments()}`);

// (2) Every syllabus topic, per program record: evidence passages, else crosswalk section, else general explanation.
const rows = await db.collection("ai_syllabus_mappings").find({ kind: "mapping", "data.layer": "topic-evidence" }, { projection: { identity: 1, versionId: 1, "data.scope": 1, "data.confidence": 1, "data.auditNodeId": 1 } }).toArray();
const byNode = new Map<string, any>();
for (const r of rows) if (!byNode.has(r.data.auditNodeId)) byNode.set(r.data.auditNodeId, r);
const tally: Record<string, number> = {};
for (const r of byNode.values()) {
  let what = r.data.scope;
  if (r.data.scope === "in-syllabus") {
    if (["high", "medium", "chapter-summary"].includes(r.data.confidence)) what = `NCERT passages (${r.data.confidence})`;
    else {
      const p = readNodeId(r.identity.replace(/^evidence:/, ""));
      const sections = p.status === "ok" ? await explanationSections(db, p.node) : [];
      what = sections.length ? "crosswalk NCERT section (fallback)" : "general explanation, labelled (no NCERT text)";
    }
  }
  tally[what] = (tally[what] ?? 0) + 1;
}
console.log(JSON.stringify(tally, null, 1));
await client.close();
