/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from generated run files and MongoDB documents */
// Writes the Vedclasses ↔ NCERT crosswalk into pcmb.ai_syllabus_mappings as its own layer.
//
//   cd papers
//   node node_modules/tsx/dist/cli.mjs scripts/ncert/crosswalk-import.mts                              dry run: plan + report, no writes
//   node node_modules/tsx/dist/cli.mjs scripts/ncert/crosswalk-import.mts --apply --confirm-db pcmb    write (backs up its own records first)
//   options: --ollama-run <dir|all|none> (repeatable; default all)  --prune (remove this builder's records no longer produced)  --audit-dir <dir>
//
// Records: kind "mapping", identity "crosswalk:<app node id>", versionId "unversioned:<JEE|NEET>",
// data.layer "bank-textbook-crosswalk", data.builder "vedclasses-ncert-crosswalk-v1". Only records of this
// builder are ever written or removed; the syllabus-mapping-v1 records and everything else are untouched.
// Sections come from the final audit (exact-name / strong matches on usable text) and from local-model
// decisions (scripts/ai-syllabus-crosswalk-ollama.mts) for the unsure topics. A section is groundable only
// when its stored text is usable and passes the app's own text check. The connection string is never printed.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { tierOf, usableSection, type Tier } from "./lib/ai-crosswalk.mjs";

const PAPERS = resolve(import.meta.dirname, "..", "..");
// Local material that is never committed (NCERT PDFs, generated runs, reports, backups) lives beside the
// repository by default; NCERT_WORKSPACE points elsewhere. Committed inputs are under papers/data/ncert-grounding.
const WORKSPACE = resolve(process.env.NCERT_WORKSPACE ?? join(PAPERS, ".."));
const OLLAMA_RUNS = join(WORKSPACE, "reports", "vedclasses-ncert-ollama");
const REPORT_BASE = join(WORKSPACE, "reports", "vedclasses-ncert-crosswalk-import");
const BACKUP_BASE = join(WORKSPACE, "backups");
const COLLECTION = "ai_syllabus_mappings";
export const LAYER = "bank-textbook-crosswalk";
export const BUILDER = "vedclasses-ncert-crosswalk-v1";
const require = createRequire(join(PAPERS, "package.json"));
const { MongoClient } = require("mongodb") as typeof import("mongodb");

const argv = process.argv.slice(2);
const opt = (n: string, d?: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const all = (n: string) => argv.flatMap((a, i) => (a === n ? [argv[i + 1]] : []));
for (const a of argv) if (a.startsWith("--") && !["--apply", "--confirm-db", "--prune", "--ollama-run", "--audit-dir"].includes(a)) throw new Error(`Unknown option ${a}`);
const APPLY = argv.includes("--apply"), PRUNE = argv.includes("--prune");
const AUDIT = opt("--audit-dir", join(PAPERS, "data", "ncert-grounding", "audit"))!;
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

// ─── inputs ────────────────────────────────────────────────────────────────
type Section = Record<string, any> & { sectionId: string; inDatabase: boolean; qualityGrade: string; appRetrievable: boolean };
const nodes: Record<string, any>[] = readJson(join(AUDIT, "vedclasses-inventory.json")).nodes;
const sections: Section[] = readJson(join(AUDIT, "ncert-inventory.json")).sections;
const rows: Record<string, any>[] = readJson(join(AUDIT, "candidate-matches.json")).candidates;
const sectionById = new Map(sections.map((s) => [s.sectionId, s]));
const rowsByNode = new Map<string, Record<string, any>[]>();
for (const r of rows) rowsByNode.set(r.nodeId, [...(rowsByNode.get(r.nodeId) ?? []), r]);
// Sections that are some topic's exact-name match (that topic's own section).
const exactOwner = new Map<string, Set<string>>();
for (const r of rows) if (r.status === "exact_name_candidate" && r.sectionId) exactOwner.set(r.sectionId, (exactOwner.get(r.sectionId) ?? new Set()).add(r.nodeId));

// Local-model decisions: the newest valid record per node across the chosen runs.
const runSpecs = all("--ollama-run").length ? all("--ollama-run") : ["all"];
const runDirs = runSpecs.includes("none") ? [] : runSpecs.includes("all")
  ? (existsSync(OLLAMA_RUNS) ? readdirSync(OLLAMA_RUNS).filter((d) => !d.endsWith("-dryrun")).map((d) => join(OLLAMA_RUNS, d)) : [])
  : runSpecs.map((d) => resolve(d));
const modelDecision = new Map<string, Record<string, any>>();
for (const dir of runDirs) {
  const file = join(dir, "ai-crosswalk-decisions.jsonl");
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let r: Record<string, any>;
    try { r = JSON.parse(line); } catch { continue; } // a line cut short by an interrupted run
    if (r.source !== "ollama" || r.finalStatus === "error" || r.finalStatus === "dry-run") continue;
    const cur = modelDecision.get(r.nodeId);
    if (!cur || String(r.processedAt) > String(cur.processedAt)) modelDecision.set(r.nodeId, { ...r, run: r.carriedFrom ?? dir });
  }
}

// Reviewed by a person (papers/src/lib/ai-learning/textbook-mappings.ts reviewedSectionLinks), matched here by labels.
const REVIEWED = [{ subject: "Physics", standard: "11th", chapter: "1 Motion in a Plane: Vectors", topic: "Fundamentals of Vectors", code: "keph103", sectionNumber: "3.2", reviewedOn: "2026-11-15" }];

// ─── building records ──────────────────────────────────────────────────────
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const classOf = (std: string) => (std === "11th" ? "11" : "12");
const pagesOf = (s: Section) => {
  if (s.pages?.start) return { start: s.pages.start, end: s.pages.end };
  const m = String(s.pdfMatch?.pages ?? "").match(/^(\d+)\D+(\d+)$/);
  return m ? { start: Number(m[1]), end: Number(m[2]) } : null;
};
const sectionRef = (s: Section, extra: Record<string, unknown>) => ({
  ...extra, sectionId: s.sectionId,
  book: { codes: s.bookCodes, title: s.bookTitle, class: classOf(s.standard), subject: s.subject, part: s.part ?? null },
  chapter: { number: s.chapterNumber, name: s.chapter, code: s.chapterCode, pdf: s.pdfPath ?? null },
  section: { number: String(s.sectionNumber), name: s.section },
  pages: pagesOf(s), extracted: s.inDatabase && (s.contentChars > 0 || s.textChars > 0), indexed: !!s.appRetrievable, qualityFlags: s.qualityIssues ?? [],
});
const groundable = (s: Section | undefined) => usableSection(s as never);

type Built = { status: string; basis: string; sections: Record<string, unknown>[]; model: Record<string, unknown> | null; reason: string };
function build(node: Record<string, any>): Built {
  const cands = [...(rowsByNode.get(node.nodeId) ?? [])].sort((a, b) => b.score - a.score);
  const tier: Tier = tierOf(cands as never, sectionById as never, node.bestNcertChapter?.score ?? 0);
  const md = modelDecision.get(node.nodeId);
  const model = md ? { run: md.run, profile: md.profile ?? "full", model: md.model, decision: md.decision, coverage: md.coverage, confidence: md.confidence, processedAt: md.processedAt } : null;
  // A second section only when it matches the topic as well as the first does: itself an exact-name or strong
  // match, on usable text, in the primary's own NCERT chapter. Loosely related sections are never added.
  // A section that is another topic's exact-name match belongs to that sibling ("Inheritance of Two Genes" is not the second section of "one gene").
  const related = (primary: Section, exclude: Set<string>) => cands.find((c) => c.sectionId && !exclude.has(c.sectionId) && groundable(sectionById.get(c.sectionId))
    && ![...(exactOwner.get(c.sectionId) ?? [])].some((owner) => owner !== node.nodeId)
    && sectionById.get(c.sectionId)!.chapterCode === primary.chapterCode && ["exact_name_candidate", "strong_candidate"].includes(c.status));
  const fromAudit = (basis: string, status: string, reason: string): Built => {
    const top = cands[0], p = sectionById.get(top.sectionId)!;
    const out = [sectionRef(p, { rank: 1, role: "primary", status: "verified", basis, coverage: null, evidence: { auditStatus: top.status, auditScore: top.score } })];
    const r = related(p, new Set([p.sectionId]));
    if (r) out.push(sectionRef(sectionById.get(r.sectionId)!, { rank: 2, role: "related", status: "verified", basis, coverage: null, evidence: { auditStatus: r.status, auditScore: r.score } }));
    return { status, basis, sections: out, model, reason };
  };
  // Model-proposed sections count only on usable text, with every quote found in the passage, at medium or high confidence.
  const fromModel = (): Built | null => {
    if (!md || md.finalStatus !== "proposed" || md.confidence === "low") return null;
    const ok = (md.matches ?? []).filter((m: Record<string, any>) => groundable(sectionById.get(m.sectionId)) && m.evidenceFromTextbook?.length && m.evidenceFromTextbook.every((e: { verified: boolean }) => e.verified))
      .sort((a: Record<string, any>, b: Record<string, any>) => (a.coverage === "full" ? 0 : 1) - (b.coverage === "full" ? 0 : 1));
    if (!ok.length) return null;
    // Both sections the model chose (each with a verified quote) are kept; a second one must be in the same NCERT chapter.
    const first = sectionById.get(ok[0].sectionId)!;
    const chosen = ok.filter((m: Record<string, any>) => sectionById.get(m.sectionId)!.chapterCode === first.chapterCode).slice(0, 2);
    return { status: "model-verified", basis: "model-checked", model, reason: `local model: ${md.decision}, ${md.confidence} confidence`,
      sections: chosen.map((m: Record<string, any>, i: number) => sectionRef(sectionById.get(m.sectionId)!, { rank: i + 1, role: i ? "related" : "primary", status: "verified", basis: "model-checked", coverage: m.coverage,
        evidence: { modelReason: m.reason, quote: m.evidenceFromTextbook[0]?.quote ?? null, auditStatus: m.auditStatus ?? null } })) };
  };
  const reviewed = REVIEWED.find((r) => r.subject === node.subject && r.standard === node.standard && r.chapter === node.chapter && r.topic === node.topic);
  if (reviewed) {
    const s = sections.find((x) => x.chapterCode === reviewed.code && String(x.sectionNumber) === reviewed.sectionNumber && x.inDatabase);
    if (s && groundable(s)) return { status: "confirmed", basis: "reviewed", model, reason: `reviewed by a person on ${reviewed.reviewedOn}`, sections: [sectionRef(s, { rank: 1, role: "primary", status: "verified", basis: "reviewed", coverage: null, evidence: { reviewedOn: reviewed.reviewedOn } })] };
  }
  if (tier === "exact") return fromAudit("exact-name", "confirmed", "NCERT heading equals the topic name in the matching chapter, and its text is usable");
  if (tier === "strong") {
    if (md && (md.finalStatus === "no_match" || md.finalStatus === "needs_review")) return { status: "needs-review", basis: "strong-lexical", sections: [], model, reason: `strong name match, but the local model said ${md.finalStatus}` };
    return fromModel() ?? fromAudit("strong-lexical", "strong", "strong name and content match in the matching chapter, text usable");
  }
  if (tier === "unsure") {
    const viaModel = fromModel();
    if (viaModel) return viaModel;
    const listed = cands.filter((c) => c.sectionId && groundable(sectionById.get(c.sectionId))).slice(0, 3)
      .map((c, i) => sectionRef(sectionById.get(c.sectionId)!, { rank: i + 1, role: "candidate", status: "candidate", basis: "audit-candidate", coverage: null, evidence: { auditStatus: c.status, auditScore: c.score } }));
    if (!md) return { status: "pending-model-check", basis: "audit-candidate", sections: listed, model, reason: "waiting for the local model check" };
    const said = md.finalStatus === "proposed" ? "proposed only sections with low confidence, unusable text or unverified quotes" : `said ${md.finalStatus}`;
    return { status: md.finalStatus === "no_match" ? "model-no-match" : "needs-review", basis: "model-checked", sections: listed, model, reason: `local model ${said}` };
  }
  return { status: tier, basis: "audit", sections: [], model, reason: tier === "no-ncert-chapter" ? "no NCERT chapter matches this Vedclasses chapter" : "no candidate NCERT section has usable text" };
}

const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const records: Record<string, any>[] = [];
for (const node of nodes) {
  const b = build(node);
  const isGroundable = b.sections.some((s) => s.status === "verified" && s.indexed);
  for (const program of node.programs as string[]) {
    const appId = node.appNodeIds[program];
    const data = {
      layer: LAYER, builder: BUILDER, node: { subject: node.subject, standard: node.standard, chapter: squash(node.chapter), topic: squash(node.topic) },
      rawLabels: [{ subject: node.subject, chapter: node.chapter, topic: node.topic }], auditNodeId: node.nodeId, auditBestStatus: [...(rowsByNode.get(node.nodeId) ?? [])].sort((a, b) => b.score - a.score)[0]?.status ?? null,
      status: b.status, basis: b.basis, groundable: isGroundable, reason: b.reason, sections: b.sections, model: b.model,
      chapter: node.bestNcertChapter?.score >= 0.75 ? { code: node.bestNcertChapter.code, name: node.bestNcertChapter.name, rule: node.bestNcertChapter.rule } : null,
      questionCount: node.questionCount,
    };
    // The audit wrote app IDs with Python's separators ('", "'); the app looks records up by JSON.stringify (bankNodeId).
    // Records written before 2026-12-06 kept the audit spelling and were never found; --prune removes them.
    const rec = { kind: "mapping", identity: `crosswalk:${JSON.stringify(JSON.parse(appId))}`, versionId: `unversioned:${program}`, synthetic: false, standard: classOf(node.standard), subject: node.subject, reviewStatus: b.status, data };
    records.push({ ...rec, sourceHash: hash(rec) });
  }
}
const keyOf = (r: Record<string, any>) => `${r.kind}\u0000${r.identity}\u0000${r.versionId}`;
if (new Set(records.map(keyOf)).size !== records.length) throw new Error("Duplicate crosswalk identities");

// ─── plan, backup, apply ───────────────────────────────────────────────────
const env = parseEnv(readFileSync(join(PAPERS, ".env.local"), "utf8")) as Record<string, string>;
const DB_NAME = env.MONGODB_DB || (/^mongodb(\+srv)?:\/\/[^/]+\/[^/?]+/.test(env.MONGODB_URI) ? undefined : "pcmb");
const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 15000, appName: "crosswalk-import" });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
mkdirSync(REPORT_BASE, { recursive: true });
const REPORT = join(REPORT_BASE, `${stamp}${APPLY ? "-apply" : "-dryrun"}`);
mkdirSync(REPORT);
let plan: Record<string, unknown> = {}, applied: Record<string, unknown> | null = null;
try {
  await client.connect();
  const db = client.db(DB_NAME);
  if (APPLY && opt("--confirm-db") !== db.databaseName) throw new Error(`Pass --confirm-db ${db.databaseName} to write.`);
  const col = db.collection(COLLECTION);
  const mine = await col.find({ "data.builder": BUILDER }).toArray();
  // A crosswalk identity held by anything else would be overwritten: refuse.
  const foreign = await col.countDocuments({ identity: { $in: records.map((r) => r.identity) }, "data.builder": { $ne: BUILDER } });
  if (foreign) throw new Error(`${foreign} existing record(s) with crosswalk identities belong to another builder; refusing.`);
  const before = new Map(mine.map((r) => [keyOf(r as never), r.sourceHash]));
  const wanted = new Set(records.map(keyOf));
  const insert = records.filter((r) => !before.has(keyOf(r))), update = records.filter((r) => before.has(keyOf(r)) && before.get(keyOf(r)) !== r.sourceHash);
  const stale = mine.filter((r) => !wanted.has(keyOf(r as never)));
  plan = { database: db.databaseName, collectionCountBefore: await col.estimatedDocumentCount(), builderRecordsBefore: mine.length, insert: insert.length, update: update.length, unchanged: records.length - insert.length - update.length, stale: stale.length, prune: PRUNE };
  if (APPLY) {
    const backup = join(BACKUP_BASE, `crosswalk-import-${stamp}`);
    mkdirSync(backup, { recursive: true });
    writeFileSync(join(backup, "builder-records-before.jsonl"), mine.map((r) => JSON.stringify(r)).join("\n"));
    writeFileSync(join(backup, "README.txt"), `Records of builder ${BUILDER} in ${db.databaseName}.${COLLECTION} before the import of ${stamp} (${mine.length}).\nTo undo the import entirely: delete documents with data.builder = "${BUILDER}", then re-insert these lines.\n`);
    // Filter includes the builder: a same-key record of another builder never matches, and its unique index stops the insert.
    const writes = [...insert, ...update].map((r) => ({ replaceOne: { filter: { kind: r.kind, identity: r.identity, versionId: r.versionId, "data.builder": BUILDER }, replacement: r, upsert: true } }));
    let inserted = 0, replaced = 0;
    for (let i = 0; i < writes.length; i += 500) {
      const res = await col.bulkWrite(writes.slice(i, i + 500), { ordered: true });
      inserted += res.upsertedCount; replaced += res.modifiedCount;
    }
    const removed = PRUNE && stale.length ? (await col.deleteMany({ "data.builder": BUILDER, _id: { $in: stale.map((r) => r._id) } })).deletedCount : 0;
    applied = { backup, inserted, replaced, removed, builderRecordsAfter: await col.countDocuments({ "data.builder": BUILDER }), collectionCountAfter: await col.estimatedDocumentCount() };
  }
} finally {
  await client.close().catch(() => {});
}

// ─── report ────────────────────────────────────────────────────────────────
const byNode = new Map<string, Record<string, any>>();
for (const r of records) byNode.set(r.data.auditNodeId, r);
const tally = (xs: string[]) => xs.reduce<Record<string, number>>((t, x) => ((t[x] = (t[x] ?? 0) + 1), t), {});
const nodeRecs = [...byNode.values()];
const questions = (pred: (r: Record<string, any>) => boolean) => nodeRecs.filter(pred).reduce((n, r) => n + r.data.questionCount, 0);
const summary = {
  generatedAt: new Date().toISOString(), mode: APPLY ? "apply" : "dry-run", audit: AUDIT, ollamaRuns: runDirs, modelDecisions: modelDecision.size,
  records: records.length, nodes: nodeRecs.length, nodeStatus: tally(nodeRecs.map((r) => r.data.status)),
  groundableNodes: nodeRecs.filter((r) => r.data.groundable).length, groundableQuestions: questions((r) => r.data.groundable), totalQuestions: questions(() => true),
  nodesWithTwoSections: nodeRecs.filter((r) => r.data.groundable && r.data.sections.filter((s: Record<string, unknown>) => s.status === "verified").length > 1).length,
  plan, applied,
};
writeFileSync(join(REPORT, "summary.json"), JSON.stringify(summary, null, 1));
writeFileSync(join(REPORT, "records-preview.json"), JSON.stringify(nodeRecs.map((r) => ({ identity: r.identity, status: r.data.status, basis: r.data.basis, node: r.data.node, sections: r.data.sections.map((s: Record<string, any>) => `${s.chapter.code} ${s.section.number} ${s.section.name} [${s.status}/${s.role}]`), reason: r.data.reason })), null, 1));
const st = summary.nodeStatus;
writeFileSync(join(REPORT, "summary.md"), [
  `# Crosswalk import — ${summary.mode} (${summary.generatedAt})`, "",
  `Builder \`${BUILDER}\`, layer \`${LAYER}\`, collection \`${COLLECTION}\` (database ${plan.database ?? "?"}; host redacted).`, "",
  `Nodes: ${summary.nodes} → records ${summary.records} (one per program). Local-model decisions used: ${summary.modelDecisions} (from ${runDirs.length} run directories).`, "",
  "| Node status | Nodes |", "|---|---|", ...Object.entries(st).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} |`), "",
  `Groundable (explanations use the textbook): **${summary.groundableNodes} nodes**, ${summary.groundableQuestions} of ${summary.totalQuestions} questions; with a second related section: ${summary.nodesWithTwoSections}.`, "",
  `Plan: ${JSON.stringify(plan)}`, "", applied ? `Applied: ${JSON.stringify(applied)}` : "Dry run: nothing written.", "",
].join("\n"));
console.log(JSON.stringify({ report: REPORT, nodeStatus: st, groundableNodes: summary.groundableNodes, groundableQuestions: summary.groundableQuestions, nodesWithTwoSections: summary.nodesWithTwoSections, plan, applied }, null, 1));
