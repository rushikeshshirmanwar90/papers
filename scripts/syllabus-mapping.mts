// Official syllabus ↔ NCERT ↔ question bank mapping import.
//
//   node node_modules/tsx/dist/cli.mjs scripts/syllabus-mapping.mts                  dry run: report only
//   … scripts/syllabus-mapping.mts --target mongodb://127.0.0.1:27017/mapping_test   dry run + diff against the target
//   … scripts/syllabus-mapping.mts --apply --target mongodb://127.0.0.1:27017/mapping_test [--prune]
//   … scripts/syllabus-mapping.mts --into-app                                       dry run + diff against the app database
//   … scripts/syllabus-mapping.mts --into-app --apply --confirm-db pcmb             import into the app database
//
// Sources (read-only): the app database in .env.local (textbooks, questions),
// data/official/extracted/*.structure.json checked against their source
// receipts, and data/ncert/section-pages.json (scripts/ncert_section_pages.py).
// Writes go to a loopback test database (--target), or, only with --into-app and
// --confirm-db naming it, to the app database's ai_syllabus_mappings collection.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { parseEnv } from "node:util";
import { join, resolve } from "node:path";
import mongoose from "mongoose";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string, fallback?: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : fallback;
};
const workspace = resolve(import.meta.dirname, "..", "..");
const officialDir = option("--official", join(workspace, "data", "official"))!;
const pagesFile = option("--pages", join(workspace, "data", "ncert", "section-pages.json"))!;
const reportDir = option("--report-dir", join(workspace, "reports", "syllabus-mapping"))!;
const target = option("--target");
const apply = flag("--apply");
const intoApp = flag("--into-app");
if (target && intoApp) throw new Error("Pass either --target or --into-app, not both.");
if (apply && !target && !intoApp) throw new Error("--apply needs --target <loopback mongodb:// test database> or --into-app --confirm-db <app database>.");

Object.assign(process.env, parseEnv(readFileSync(".env.local", "utf8")));
// Reading the sources loads app models; never let that build or create anything.
mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);
const { buildMappings, BUILDER } = await import("../src/lib/syllabus-mapping/build");
const { readBankCells, readBankCounts, readTextbookSections } = await import("../src/lib/syllabus-mapping/sources");
const { applyImport, assertTestTarget, planImport } = await import("../src/lib/syllabus-mapping/import");
const { reviewedSectionLinks } = await import("../src/lib/ai-learning/textbook-mappings");
const { PROGRAM_INFO } = await import("../src/lib/school");
const { connectDB } = await import("../src/lib/db");
if (target) assertTestTarget(target); // fail before reading anything

// Official versions: which program each is for is stated here, not inferred.
const VERSIONS = [
  { file: "jee-main-2027", program: "JEE" as const },
  { file: "neet-ug-2026", program: "NEET" as const },
];
const versions = VERSIONS.map(({ file, program }) => {
  const structure = JSON.parse(readFileSync(join(officialDir, "extracted", `${file}.structure.json`), "utf8"));
  const receipt = JSON.parse(readFileSync(join(officialDir, `${file}.source.json`), "utf8"));
  if (receipt.sha256 !== structure.source.sha256) throw new Error(`${file}: official source checksum mismatch`);
  return {
    versionId: structure.version_id, program, exam: structure.source.exam, year: structure.source.exam_year, sourceSha256: structure.source.sha256,
    units: structure.units.map((u: Record<string, unknown>) => ({ id: u.id, subject: u.subject, number: u.number, title: u.title, text: u.text, pageStart: u.page_start, pageEnd: u.page_end })),
  };
});
const pages = JSON.parse(readFileSync(pagesFile, "utf8"));

const source = await connectDB();
let sections, bank, counts;
const appDatabase = source.connection.db!.databaseName;
if (intoApp && apply && option("--confirm-db") !== appDatabase) throw new Error(`Pass --confirm-db ${appDatabase} to write into the app database.`);
try {
  const db = source.connection.db!;
  [sections, bank, counts] = await Promise.all([readTextbookSections(db), readBankCells(db), readBankCounts(db)]);
} finally {
  await source.disconnect();
}

const { records, report } = buildMappings({
  versions, sections, pages, bank, reviewed: reviewedSectionLinks,
  programSubjects: { JEE: PROGRAM_INFO.JEE.allowed, NEET: PROGRAM_INFO.NEET.allowed },
});
const pageRefs = records.filter((r) => r.data.layer === "unit-textbook" && r.data.pages).length;

// Question coverage (counts only), with each program's own PYQs and the shared "others".
type Labels = { subject: string; chapter: string; topic: string }[];
const questionsOf = (program: "JEE" | "NEET", standard: string, raw: Labels) => raw.reduce((t, r) => {
  const c = counts.get(JSON.stringify([r.subject, standard, r.chapter, r.topic]));
  return { pyqs: t.pyqs + (c?.[`pyqs:${program}`] ?? 0), others: t.others + (c?.others ?? 0) };
}, { pyqs: 0, others: 0 });
const coverage: Record<string, unknown> = {};
for (const program of ["JEE", "NEET"] as const) {
  const nodes = records.filter((r) => r.versionId === `unversioned:${program}` && r.data.layer === "bank-textbook");
  const byStatus: Record<string, { nodes: number; pyqs: number; others: number }> = {};
  for (const r of nodes) {
    const d = r.data as { node: { standard: string }; rawLabels: Labels };
    const q = questionsOf(program, d.node.standard, d.rawLabels);
    const t = (byStatus[r.reviewStatus] ??= { nodes: 0, pyqs: 0, others: 0 });
    t.nodes++; t.pyqs += q.pyqs; t.others += q.others;
  }
  coverage[program] = byStatus;
}
const unitQuestions: Record<string, { pyqs: number; others: number; verifiedNodes: number }> = {};
for (const version of versions) {
  for (const r of records.filter((r) => r.versionId === version.versionId && r.data.layer === "unit-bank")) {
    const d = r.data as { bank: { standard: string }; rawLabels: Labels; units: { unitId: string; status: string }[] };
    for (const u of d.units.filter((u) => u.status === "verified")) {
      const q = questionsOf(version.program, d.bank.standard, d.rawLabels);
      const t = (unitQuestions[u.unitId] ??= { pyqs: 0, others: 0, verifiedNodes: 0 });
      t.pyqs += q.pyqs; t.others += q.others; t.verifiedNodes++;
    }
  }
}
const summary = {
  builder: BUILDER, at: new Date().toISOString(), mode: apply ? "apply" : "dry-run",
  inputs: { officialUnits: versions.reduce((n, v) => n + v.units.length, 0), textbookSections: sections.length, textbookChapters: new Set(sections.map((s) => s.code)).size,
    indexedSections: sections.filter((s) => s.retrievable).length, bankCells: bank.length, pdfChaptersWithHeadings: Object.keys(pages).length },
  records: { total: records.length, byLayer: records.reduce<Record<string, number>>((t, r) => ((t[String(r.data.layer)] = (t[String(r.data.layer)] ?? 0) + 1), t), {}), unitSectionLinksWithPages: pageRefs },
  report,
  questionCoverage: { byProgramAndStatus: coverage, byUnitVerifiedNodes: unitQuestions },
} as Record<string, unknown>;

if (target || intoApp) {
  const name = target ? assertTestTarget(target) : appDatabase;
  const connection = await mongoose.createConnection(target ?? process.env.MONGODB_URI!, { dbName: name }).asPromise();
  try {
    const db = connection.db!;
    const plan = await planImport(db, records);
    summary.target = { database: name, insert: plan.insert.length, update: plan.update.length, unchanged: plan.unchanged, stale: plan.stale.length };
    if (apply) summary.applied = await applyImport(db, records, { prune: flag("--prune") });
  } finally {
    await connection.close();
  }
}

mkdirSync(reportDir, { recursive: true });
const stamp = String(summary.at).replace(/[:.]/g, "-");
writeFileSync(join(reportDir, `${apply ? "apply" : "dry-run"}-${stamp}.json`), JSON.stringify(summary, null, 1));
writeFileSync(join(reportDir, `${apply ? "apply" : "dry-run"}-${stamp}.md`), markdown());

// A readable summary and the manual-review lists. Every line comes from the records above.
function markdown() {
  const lines = [`# Syllabus mapping ${summary.mode} (${summary.at})`, "", `Builder \`${BUILDER}\`. Inputs: ${JSON.stringify(summary.inputs)}.`, ""];
  for (const v of versions) {
    const r = (report.versions as Record<string, { textbook: Record<string, number>; bank: Record<string, number>; unitLinks: Record<string, number>; detail: { id: string; title: string; textbook: string; bank: string; verifiedSections: number; indexedSections: number; verifiedBankNodes: number }[] }>)[v.versionId];
    lines.push(`## ${v.exam} ${v.year} (${v.units.length} official units)`, "", `Unit textbook status: ${JSON.stringify(r.textbook)}. Unit→bank status: ${JSON.stringify(r.bank)}. Unit→section links: ${JSON.stringify(r.unitLinks)}.`, "",
      "| Unit | Title | Textbook | Verified sections (indexed) | Bank | Verified bank topics | PYQs | Others |", "|---|---|---|---|---|---|---|---|");
    for (const u of r.detail) {
      const q = unitQuestions[u.id] ?? { pyqs: 0, others: 0 };
      lines.push(`| ${u.id.split(":").slice(2).join(":")} | ${u.title} | ${u.textbook} | ${u.verifiedSections} (${u.indexedSections}) | ${u.bank} | ${u.verifiedBankNodes} | ${q.pyqs} | ${q.others} |`);
    }
    lines.push("");
  }
  for (const program of ["JEE", "NEET"] as const) {
    lines.push(`## Bank topics → NCERT (unversioned:${program})`, "", "| Status | Nodes | Program PYQs | Others |", "|---|---|---|---|");
    for (const [status, t] of Object.entries(coverage[program] as Record<string, { nodes: number; pyqs: number; others: number }>)) lines.push(`| ${status} | ${t.nodes} | ${t.pyqs} | ${t.others} |`);
    const unmapped = new Map<string, number>();
    for (const r of records.filter((r) => r.versionId === `unversioned:${program}` && r.data.layer === "bank-textbook" && r.reviewStatus === "unmapped")) {
      const d = r.data as { node: { subject: string; standard: string; chapter: string }; rawLabels: Labels };
      const key = `${d.node.subject} ${d.node.standard} · ${d.node.chapter}`;
      const q = questionsOf(program, d.node.standard, d.rawLabels);
      unmapped.set(key, (unmapped.get(key) ?? 0) + q.pyqs + q.others);
    }
    lines.push("", `Bank chapters with no NCERT chapter (manual decision; questions):`, "", ...[...unmapped].sort((a, b) => b[1] - a[1]).map(([k, n]) => `- ${k} (${n})`), "");
  }
  return lines.join("\n");
}
console.log(JSON.stringify({ ...summary, report: { versions: Object.fromEntries(Object.entries(report.versions as Record<string, Record<string, unknown>>).map(([k, v]) => [k, { ...v, detail: undefined }])), bank: report.bank } }, null, 1));
