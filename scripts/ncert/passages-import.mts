/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from generated run files and MongoDB documents */
// Writes the NCERT passage corpus and the per-topic evidence into pcmb, for explanations grounded on PDF text.
//
//   cd papers
//   node node_modules/tsx/dist/cli.mjs scripts/ncert/passages-import.mts                              dry run: plan + report, no writes
//   node node_modules/tsx/dist/cli.mjs scripts/ncert/passages-import.mts --apply --confirm-db pcmb    write (backs up its own records first)
//   options: --corpus <dir> --evidence <dir> (default: the newest runs under data/ncert/generated)  --prune (remove this builder's records no longer produced)
//
// Two builders, each writing only its own records (user-authorised 2026-12-06, "option A"):
//   ai_textbook_passages   one document per passage (scripts/ncert_corpus.py): _id = passage id ("keph104:4.4:3"),
//                          builder "ncert-passages-v1". A new collection; nothing else is stored in it.
//   ai_syllabus_mappings   one record per topic and program (scripts/topic_evidence.py): kind "mapping",
//                          identity "evidence:<app node id>", versionId "unversioned:<JEE|NEET>", data.layer
//                          "topic-evidence", data.builder "ncert-topic-evidence-v1". Other layers are untouched.
// To undo: delete documents with builder / data.builder of these names (backups hold the previous versions).
// The connection string is never printed.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";

const PAPERS = resolve(import.meta.dirname, "..", "..");
// Local material that is never committed (NCERT PDFs, generated runs, reports, backups) lives beside the
// repository by default; NCERT_WORKSPACE points elsewhere. Committed inputs are under papers/data/ncert-grounding.
const WORKSPACE = resolve(process.env.NCERT_WORKSPACE ?? join(PAPERS, ".."));
const GENERATED = join(WORKSPACE, "data", "ncert", "generated");
const REPORT_BASE = join(WORKSPACE, "reports", "ncert-passages-import");
const BACKUP_BASE = join(WORKSPACE, "backups");
export const PASSAGES = "ai_textbook_passages";
export const PASSAGE_BUILDER = "ncert-passages-v1";
const MAPPINGS = "ai_syllabus_mappings";
export const EVIDENCE_LAYER = "topic-evidence";
export const EVIDENCE_BUILDER = "ncert-topic-evidence-v1";
const require = createRequire(join(PAPERS, "package.json"));
const { MongoClient } = require("mongodb") as typeof import("mongodb");

const argv = process.argv.slice(2);
const opt = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
for (const a of argv) if (a.startsWith("--") && !["--apply", "--confirm-db", "--prune", "--corpus", "--evidence"].includes(a)) throw new Error(`Unknown option ${a}`);
const APPLY = argv.includes("--apply"), PRUNE = argv.includes("--prune");
/** The newest run directory holding `file` (runs are named by UTC timestamp). */
const newest = (dir: string, file: string) => join(dir, readdirSync(dir).filter((d) => existsSync(join(dir, d, file))).sort().at(-1)!);
const CORPUS = resolve(opt("--corpus") ?? newest(join(GENERATED, "corpus"), "passages.jsonl"));
const EVIDENCE = resolve(opt("--evidence") ?? newest(join(GENERATED, "topic-evidence"), "evidence.jsonl"));
for (const [dir, file] of [[CORPUS, "passages.jsonl"], [EVIDENCE, "evidence.jsonl"]]) if (!existsSync(join(dir, file))) throw new Error(`${file} not found in ${dir}`);
const lines = (p: string) => readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const run = (dir: string) => dir.split(/[\\/]/).at(-1)!;

// ─── records ───────────────────────────────────────────────────────────────
const SUBJECT: Record<string, string> = { physics: "Physics", chemistry: "Chemistry", mathematics: "Mathematics", biology: "Biology" };
const passages = lines(join(CORPUS, "passages.jsonl")).map((p) => {
  const doc = {
    _id: p.id as string, builder: PASSAGE_BUILDER, corpusRun: run(CORPUS),
    code: p.code, book: p.book, bookId: p.bookId ?? null, subject: SUBJECT[p.subject], standard: p.class === 11 ? "11th" : "12th", part: p.part, exams: p.exams,
    chapterNumber: p.chapterNumber, chapter: p.chapter ?? null, kind: p.kind, section: p.section, subsection: p.subsection, example: p.example ?? null,
    labelReliable: p.labelReliable, pages: p.pages, words: p.words, unreadable: p.unreadable, text: p.text, bold: p.bold, equations: p.equations,
  };
  // The run name is provenance, not content: it never changes the hash.
  const content: Record<string, unknown> = { ...doc };
  delete content.corpusRun;
  return { ...doc, sourceHash: hash(content) };
});
if (new Set(passages.map((p) => p._id)).size !== passages.length) throw new Error("Duplicate passage ids");
const passageIds = new Set(passages.map((p) => p._id));

const classOf = (std: string) => (std === "11th" ? "11" : "12");
const evidence = lines(join(EVIDENCE, "evidence.jsonl")).flatMap((e) => Object.entries(e.appNodeIds as Record<string, string>).map(([program, appId]) => {
  const missing = (e.passages as { id: string }[]).filter((p) => !passageIds.has(p.id));
  if (missing.length) throw new Error(`Evidence for ${e.nodeId} names passages not in the corpus: ${missing.map((p) => p.id).join(", ")}`);
  const data = {
    layer: EVIDENCE_LAYER, builder: EVIDENCE_BUILDER, evidenceRun: run(EVIDENCE), corpusRun: run(CORPUS), auditNodeId: e.nodeId,
    node: { subject: e.subject, standard: e.standard, chapter: e.chapter, topic: e.topic }, scope: e.scope, method: e.method ?? null,
    confidence: e.confidence, topicTermCoverage: e.topicTermCoverage ?? null, ncertChapters: e.ncertChapters, questionCount: e.questionCount,
    passages: e.passages,
    // Fact sheet: formulas several worked solutions use, and the book's bold statements and terms (topic_evidence.py facts_for).
    facts: e.facts ?? null,
  };
  // The audit wrote app IDs with Python's separators ('", "'); the app builds them with JSON.stringify (bankNodeId), so re-serialize.
  const rec = { kind: "mapping", identity: `evidence:${JSON.stringify(JSON.parse(appId))}`, versionId: `unversioned:${program}`, synthetic: false, standard: classOf(e.standard), subject: e.subject, reviewStatus: e.confidence, data };
  const stable: Record<string, unknown> = { ...data };
  delete stable.evidenceRun;
  delete stable.corpusRun;
  return { ...rec, sourceHash: hash({ ...rec, data: stable }) };
}));
const keyOf = (r: { kind: string; identity: string; versionId: string }) => `${r.kind}\u0000${r.identity}\u0000${r.versionId}`;
if (new Set(evidence.map(keyOf)).size !== evidence.length) throw new Error("Duplicate evidence identities");

// ─── plan, backup, apply ───────────────────────────────────────────────────
const env = parseEnv(readFileSync(join(PAPERS, ".env.local"), "utf8")) as Record<string, string>;
const DB_NAME = env.MONGODB_DB || (/^mongodb(\+srv)?:\/\/[^/]+\/[^/?]+/.test(env.MONGODB_URI) ? undefined : "pcmb");
const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 15000, appName: "ncert-passages-import" });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const REPORT = join(REPORT_BASE, `${stamp}${APPLY ? "-apply" : "-dryrun"}`);
mkdirSync(REPORT, { recursive: true });
const plan: Record<string, unknown> = {};
let applied: Record<string, unknown> | null = null;
try {
  await client.connect();
  const db = client.db(DB_NAME);
  if (APPLY && opt("--confirm-db") !== db.databaseName) throw new Error(`Pass --confirm-db ${db.databaseName} to write.`);
  plan.database = db.databaseName;

  // Passages: the collection holds this builder's documents only.
  const pcol = db.collection<{ _id: string } & Record<string, any>>(PASSAGES);
  const foreignPassages = await pcol.countDocuments({ builder: { $ne: PASSAGE_BUILDER } });
  if (foreignPassages) throw new Error(`${PASSAGES} holds ${foreignPassages} document(s) of another builder; refusing.`);
  const pBefore = await pcol.find({}, { projection: { _id: 1, sourceHash: 1 } }).toArray();
  const pHash = new Map(pBefore.map((d) => [d._id as string, d.sourceHash]));
  const pWrite = passages.filter((p) => pHash.get(p._id) !== p.sourceHash);
  const pStale = pBefore.filter((d) => !passageIds.has(d._id as string));
  plan.passages = { before: pBefore.length, insert: passages.filter((p) => !pHash.has(p._id)).length, update: pWrite.filter((p) => pHash.has(p._id)).length, unchanged: passages.length - pWrite.length, stale: pStale.length };

  // Evidence: its own layer in the mappings collection; an evidence identity held by another builder is never overwritten.
  const mcol = db.collection<Record<string, any>>(MAPPINGS);
  const mine = await mcol.find({ "data.builder": EVIDENCE_BUILDER }).toArray();
  const foreign = await mcol.countDocuments({ identity: { $in: evidence.map((r) => r.identity) }, "data.builder": { $ne: EVIDENCE_BUILDER } });
  if (foreign) throw new Error(`${foreign} record(s) with evidence identities belong to another builder; refusing.`);
  const eHash = new Map(mine.map((r) => [keyOf(r as never), r.sourceHash]));
  const wanted = new Set(evidence.map(keyOf));
  const eWrite = evidence.filter((r) => eHash.get(keyOf(r)) !== r.sourceHash);
  const eStale = mine.filter((r) => !wanted.has(keyOf(r as never)));
  plan.evidence = { mappingsBefore: await mcol.estimatedDocumentCount(), builderBefore: mine.length, insert: evidence.filter((r) => !eHash.has(keyOf(r))).length, update: eWrite.filter((r) => eHash.has(keyOf(r))).length, unchanged: evidence.length - eWrite.length, stale: eStale.length };
  plan.prune = PRUNE;

  if (APPLY) {
    const backup = join(BACKUP_BASE, `passages-import-${stamp}`);
    mkdirSync(backup, { recursive: true });
    writeFileSync(join(backup, "passages-before.jsonl"), (await pcol.find({}).toArray()).map((d) => JSON.stringify(d)).join("\n"));
    writeFileSync(join(backup, "evidence-before.jsonl"), mine.map((r) => JSON.stringify(r)).join("\n"));
    writeFileSync(join(backup, "README.txt"), [
      `Before the passages import of ${stamp} into ${db.databaseName}:`,
      `  passages-before.jsonl  every document of ${PASSAGES} (${pBefore.length}); the collection holds builder ${PASSAGE_BUILDER} only.`,
      `  evidence-before.jsonl  ${MAPPINGS} records with data.builder = ${EVIDENCE_BUILDER} (${mine.length}).`,
      `To undo: delete those documents (or drop ${PASSAGES} when it held none before), then re-insert these lines.`, "",
    ].join("\n"));
    let pDone = 0, eInserted = 0, eReplaced = 0;
    const pOps = pWrite.map((p) => ({ replaceOne: { filter: { _id: p._id, builder: PASSAGE_BUILDER }, replacement: p, upsert: true } }));
    for (let i = 0; i < pOps.length; i += 500) { const r = await pcol.bulkWrite(pOps.slice(i, i + 500), { ordered: true }); pDone += r.upsertedCount + r.modifiedCount; }
    await pcol.createIndex({ code: 1, "section.number": 1 }, { name: "code_section" });
    await pcol.createIndex({ subject: 1, standard: 1, kind: 1 }, { name: "subject_standard_kind" });
    const eOps = eWrite.map((r) => ({ replaceOne: { filter: { kind: r.kind, identity: r.identity, versionId: r.versionId, "data.builder": EVIDENCE_BUILDER }, replacement: r, upsert: true } }));
    for (let i = 0; i < eOps.length; i += 500) { const r = await mcol.bulkWrite(eOps.slice(i, i + 500), { ordered: true }); eInserted += r.upsertedCount; eReplaced += r.modifiedCount; }
    const pRemoved = PRUNE && pStale.length ? (await pcol.deleteMany({ builder: PASSAGE_BUILDER, _id: { $in: pStale.map((d) => d._id) } })).deletedCount : 0;
    const eRemoved = PRUNE && eStale.length ? (await mcol.deleteMany({ "data.builder": EVIDENCE_BUILDER, _id: { $in: eStale.map((r) => r._id) } })).deletedCount : 0;
    applied = {
      backup, passagesWritten: pDone, passagesRemoved: pRemoved, passagesAfter: await pcol.countDocuments({}),
      evidenceInserted: eInserted, evidenceReplaced: eReplaced, evidenceRemoved: eRemoved, evidenceAfter: await mcol.countDocuments({ "data.builder": EVIDENCE_BUILDER }), mappingsAfter: await mcol.estimatedDocumentCount(),
    };
  }
} finally {
  await client.close().catch(() => {});
}

// ─── report ────────────────────────────────────────────────────────────────
const tally = (xs: string[]) => xs.reduce<Record<string, number>>((t, x) => ((t[x] = (t[x] ?? 0) + 1), t), {});
const summary = {
  generatedAt: new Date().toISOString(), mode: APPLY ? "apply" : "dry-run", corpus: CORPUS, evidence: EVIDENCE,
  passages: passages.length, passagesByKind: tally(passages.map((p) => p.kind)), evidenceRecords: evidence.length,
  evidenceByScopeConfidence: tally(evidence.map((r) => `${r.data.scope}/${r.data.confidence}`)), plan, applied,
};
writeFileSync(join(REPORT, "summary.json"), JSON.stringify(summary, null, 1));
writeFileSync(join(REPORT, "summary.md"), [
  `# NCERT passages import: ${summary.mode} (${summary.generatedAt})`, "",
  `Corpus \`${CORPUS}\`; evidence \`${EVIDENCE}\`. Database ${plan.database ?? "?"} (host redacted).`, "",
  `- \`${PASSAGES}\` (builder \`${PASSAGE_BUILDER}\`): ${summary.passages} passages ${JSON.stringify(summary.passagesByKind)}.`,
  `- \`${MAPPINGS}\` layer \`${EVIDENCE_LAYER}\` (builder \`${EVIDENCE_BUILDER}\`): ${summary.evidenceRecords} records (one per topic and program) ${JSON.stringify(summary.evidenceByScopeConfidence)}.`, "",
  `Plan: ${JSON.stringify(plan)}`, "", applied ? `Applied: ${JSON.stringify(applied)}` : "Dry run: nothing written.", "",
].join("\n"));
console.log(JSON.stringify({ report: REPORT, passages: summary.passages, evidenceRecords: summary.evidenceRecords, plan, applied }, null, 1));
