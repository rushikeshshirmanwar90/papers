import type { Db, Document } from "mongodb";
import { otherFilter, pyqFilter } from "@/lib/pyq";
import type { QuestionBank, SchoolSubject } from "@/lib/school";
import { squash } from "./match";
import { BANK_VERSION, bankNodeId, schoolSubject, type Program } from "./build";

// What the learning page may say about one syllabus unit: its textbook
// material (from ai_syllabus_mappings) and its questions (counted live from
// the question bank with the existing pool filters). Read-only; questions are
// never copied, changed or marked here.

export const MAPPINGS = "ai_syllabus_mappings";
const PROGRAMS: readonly Program[] = ["JEE", "NEET"];

export interface BankNode {
  version: string;
  subject: string;
  standard: "11" | "12";
  chapter: string;
  topic: string;
}

export type IdentityStatus = "ok" | "invalid" | "unsupported-version" | "unsupported-subtopic" | "other-version" | "other-subject" | "out-of-syllabus";

/** The app's node ID (learning-node.ts). Official-version and subtopic IDs are reported, never resolved to something nearby. */
export function readNodeId(raw: unknown): { status: "ok"; node: BankNode } | { status: Exclude<IdentityStatus, "ok" | "other-version" | "other-subject" | "out-of-syllabus"> } {
  if (typeof raw !== "string" || !raw || raw.length > 2000) return { status: "invalid" };
  let parts: unknown;
  try {
    parts = JSON.parse(raw);
  } catch {
    return { status: "invalid" };
  }
  if (!Array.isArray(parts) || parts.length !== 6 || !parts.every((p) => typeof p === "string")) return { status: "invalid" };
  const [version, subject, standard, chapter, topic, subtopic] = parts as string[];
  if (!version || !subject || !chapter.trim() || (standard !== "11" && standard !== "12")) return { status: "invalid" };
  if (subtopic) return { status: "unsupported-subtopic" };
  if (!PROGRAMS.some((p) => version === BANK_VERSION(p))) return { status: "unsupported-version" };
  return { status: "ok", node: { version, subject, standard, chapter, topic } };
}

/** The program a node's version names: exactly "unversioned:JEE" or "unversioned:NEET". */
export const programOfVersion = (version: string): Program | null => PROGRAMS.find((p) => version === BANK_VERSION(p)) ?? null;

type Section = { status: string; book: Record<string, unknown>; chapter: { number: number; name: string; code: string; pdf: string | null }; section: { number: string; name: string }; pages: unknown; indexed: boolean; extracted: boolean; rank?: number; role?: string };
type MappingInfo = { status: string; reason: string; layer?: "crosswalk" | "evidence"; basis?: string };

export type TextbookStatus = "available" | "partial" | "not-indexed" | "ambiguous" | "unmapped" | "not-imported";

/** The Vedclasses ↔ NCERT crosswalk layer (scripts/crosswalk-import.mts): ranked, groundable sections per node. */
export const CROSSWALK_LAYER = "bank-textbook-crosswalk";

/**
 * Topic evidence (scripts/passages-import.mts): per node, the NCERT passages that teach it, found by search over
 * passages taken straight from the PDFs (ai_textbook_passages), whatever heading they sit under. Preferred over
 * the crosswalk, whose sections are stored text and often broken. Only these confidence levels ground an
 * explanation; a low or empty one leaves the node to the crosswalk or the labelled general explanation.
 */
export const EVIDENCE_LAYER = "topic-evidence";
export const PASSAGES = "ai_textbook_passages";
export const GROUNDING_CONFIDENCE = ["high", "medium", "chapter-summary"] as const;

export type EvidencePassage = {
  _id: string; code: string; book: string; subject: string; standard: string; part: number; chapterNumber: number; chapter: string | null;
  kind: "prose" | "example" | "summary" | "points-to-ponder" | "front"; section: { number: string; title: string } | null; example: string | null;
  labelReliable: boolean; pages: [number, number]; text: string;
};
/** A topic's fact sheet: formulas at least three of its worked solutions use, and what the book prints in bold. */
export type EvidenceFacts = { formulas: { latex: string; support: number }[]; keyStatements: string[]; keyTerms: string[] };
type EvidenceData = { scope: string; confidence: string; method: string | null; node: { chapter: string; topic: string }; passages: { id: string }[]; facts?: EvidenceFacts | null };

const nodeIdentity = (program: Program, node: BankNode) => bankNodeId(program, schoolSubject(node.subject), node.standard === "11" ? "11th" : "12th", squash(node.chapter), squash(node.topic));

/** The node's groundable evidence, its passages in rank order; null when it has none (or only low confidence). */
async function nodeEvidence(db: Db, node: BankNode): Promise<{ data: EvidenceData; passages: EvidencePassage[] } | null> {
  const program = programOfVersion(node.version);
  if (!program) return null;
  const record = await db.collection(MAPPINGS).findOne({ kind: "mapping", versionId: node.version, identity: `evidence:${nodeIdentity(program, node)}`, "data.layer": EVIDENCE_LAYER }, { projection: { _id: 0, data: 1 }, maxTimeMS: 5000 });
  const data = record?.data as EvidenceData | undefined;
  if (!data || data.scope !== "in-syllabus" || !(GROUNDING_CONFIDENCE as readonly string[]).includes(data.confidence) || !data.passages.length) return null;
  const ids = data.passages.map((p) => p.id);
  const found = await db.collection<EvidencePassage>(PASSAGES).find({ _id: { $in: ids } }, { projection: { bold: 0, equations: 0 }, maxTimeMS: 5000 }).toArray();
  const byId = new Map(found.map((p) => [p._id, p]));
  const passages = ids.map((id) => byId.get(id)).filter((p): p is EvidencePassage => !!p);
  return passages.length ? { data, passages } : null;
}

/** The passages an explanation of this node is grounded in, most relevant first; empty when evidence does not ground it. */
export async function explanationPassages(db: Db, node: BankNode): Promise<EvidencePassage[]> {
  return (await nodeEvidence(db, node))?.passages ?? [];
}

/** The passages and the fact sheet an explanation of this node is grounded in; null when evidence does not ground it. */
export async function explanationEvidence(db: Db, node: BankNode): Promise<{ passages: EvidencePassage[]; facts: EvidenceFacts | null } | null> {
  const evidence = await nodeEvidence(db, node);
  return evidence ? { passages: evidence.passages, facts: evidence.data.facts ?? null } : null;
}

/** The learning page's textbook block from evidence: the NCERT sections its passages come from (labels that can be trusted only). */
function evidenceTextbook({ data, passages }: { data: EvidenceData; passages: EvidencePassage[] }) {
  const bookOf = (p: EvidencePassage) => ({ codes: [p.book], title: `NCERT Class ${p.standard === "11th" ? 11 : 12} ${p.subject}`, class: p.standard === "11th" ? "11" : "12", subject: p.subject, part: p.part });
  const chapterOf = (p: EvidencePassage) => ({ number: p.chapterNumber, name: p.chapter ?? "", code: p.code, pdf: null });
  const sections = new Map<string, Section>();
  for (const p of passages) {
    if (!p.section || !p.labelReliable || (p.kind !== "prose" && p.kind !== "example")) continue;
    const key = `${p.code}|${p.section.number}`;
    const seen = sections.get(key);
    if (seen) {
      const pages = seen.pages as { start: number; end: number };
      seen.pages = { start: Math.min(pages.start, p.pages[0]), end: Math.max(pages.end, p.pages[1]) };
      continue;
    }
    sections.set(key, { status: "verified", book: bookOf(p), chapter: chapterOf(p), section: { number: p.section.number, name: p.section.title }, pages: { start: p.pages[0], end: p.pages[1] }, indexed: true, extracted: true, rank: sections.size + 1, role: sections.size ? "related" : "primary" });
  }
  const chapters = [...new Map(passages.map((p) => [p.code, { status: "verified", rule: "evidence", book: bookOf(p), chapter: chapterOf(p) }])).values()];
  return {
    status: "available" as TextbookStatus, mapping: { status: data.confidence, reason: data.method ?? "evidence", layer: "evidence" as const, basis: "pdf-passages" },
    chapters, sections: [...sections.values()], rawLabels: [{ chapter: data.node.chapter, topic: data.node.topic }],
  };
}

/**
 * The textbook side of a bank node: its crosswalk record when that names a
 * groundable section (verified and indexed), else its bank-textbook record.
 */
export async function nodeTextbook(db: Db, node: BankNode): Promise<{ status: TextbookStatus; mapping: MappingInfo | null; chapters: unknown[]; sections: Section[]; rawLabels?: { chapter: string; topic: string }[] }> {
  const program = programOfVersion(node.version);
  if (!program) return { status: "not-imported" as TextbookStatus, mapping: null, chapters: [], sections: [] };
  // Whitespace is normalized here exactly as the import did; a label that
  // only normalizes onto another one was recorded as ambiguous there.
  const identity = nodeIdentity(program, node);
  const evidence = await nodeEvidence(db, node);
  if (evidence) return evidenceTextbook(evidence);
  const mappings = db.collection(MAPPINGS);
  const crosswalk = await mappings.findOne({ kind: "mapping", versionId: node.version, identity: `crosswalk:${identity}`, "data.layer": CROSSWALK_LAYER }, { projection: { _id: 0, data: 1 }, maxTimeMS: 5000 });
  const cw = crosswalk?.data as { status: string; reason: string; basis: string; sections: Section[]; rawLabels: { chapter: string; topic: string }[] } | undefined;
  const cwSections = (cw?.sections ?? []).filter((s) => s.status === "verified" && s.indexed).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  if (cw && cwSections.length) {
    const chapters = [...new Map(cwSections.map((s) => [s.chapter.code, { status: "verified", rule: `crosswalk:${cw.basis}`, book: s.book, chapter: s.chapter }])).values()];
    return { status: "available", mapping: { status: cw.status, reason: cw.reason, layer: "crosswalk", basis: cw.basis }, chapters, sections: cwSections, rawLabels: cw.rawLabels };
  }
  const record = await mappings.findOne({ kind: "mapping", versionId: node.version, identity, "data.layer": "bank-textbook" }, { projection: { _id: 0, reviewStatus: 1, data: 1 }, maxTimeMS: 5000 });
  if (!record) {
    const imported = await mappings.countDocuments({ kind: "mapping", versionId: node.version, "data.layer": "bank-textbook" }, { limit: 1, maxTimeMS: 5000 });
    return { status: (imported ? "unmapped" : "not-imported") as TextbookStatus, mapping: null, chapters: [], sections: [] };
  }
  const data = record.data as { status: string; reason: string; chapters: unknown[]; sections: Section[]; rawLabels: { chapter: string; topic: string }[] };
  const verified = data.sections.filter((s) => s.status === "verified");
  const status: TextbookStatus =
    data.status === "verified" ? (verified.some((s) => s.indexed) ? "available" : "not-indexed")
    : data.status === "ambiguous" ? "ambiguous"
    : data.status === "unmapped" ? "unmapped"
    : "partial";
  return { status, mapping: { status: data.status, reason: data.reason }, chapters: data.chapters, sections: data.sections, rawLabels: data.rawLabels };
}

/**
 * The NCERT sections an explanation of this node is grounded in: from the crosswalk, its primary section
 * and at most one related section, in rank order; from a bank-textbook record, its one verified, indexed
 * section only (several are not chosen between). Empty when there is none.
 */
export async function explanationSections(db: Db, node: BankNode) {
  return groundingSections(await nodeTextbook(db, node));
}
/** The first grounding section, or null. */
export async function explanationSection(db: Db, node: BankNode) {
  return (await explanationSections(db, node))[0] ?? null;
}
function groundingSections(textbook: Awaited<ReturnType<typeof nodeTextbook>>) {
  // Evidence grounds on its passages (explanationPassages), not on stored sections.
  if (textbook.status !== "available" || textbook.mapping?.layer === "evidence") return [];
  const usable = textbook.sections.filter((s) => s.status === "verified" && s.indexed);
  const picked = textbook.mapping?.layer === "crosswalk" ? usable.slice(0, 2) : usable.length === 1 ? usable : [];
  return picked.map((s) => ({ chapterNumber: s.chapter.number, sectionNumber: s.section.number }));
}

// ─── questions ─────────────────────────────────────────────────────────────

export const POOLS = ["pyqs", "others"] as const;
const TYPES = ["MCQ", "Numerical"] as const;
const DIFFICULTIES = ["Easy", "Medium", "Hard"] as const;
type Tally = { total: number; byType: Record<string, number>; byDifficulty: Record<string, number> };
const empty = (): Tally => ({ total: 0, byType: Object.fromEntries(TYPES.map((t) => [t, 0])), byDifficulty: Object.fromEntries(DIFFICULTIES.map((d) => [d, 0])) });

/** Stored labels of a node: exactly these chapter/topic spellings, in this class. */
export interface StoredNode { standard: "11th" | "12th"; chapter: string; topic: string }

/**
 * Question counts for stored nodes of one subject, per pool (the existing
 * PYQ / Others filters; "all" is both, as in poolFilter), answer type and
 * difficulty. Counts only: nothing is read beyond the grouped fields.
 */
export async function questionCounts(db: Db, bank: QuestionBank, subject: SchoolSubject, nodes: StoredNode[]) {
  const counts = { pyqs: empty(), others: empty(), all: empty() };
  if (!nodes.length) return counts;
  const place = { $or: nodes.map((n) => ({ standard: n.standard, chapter: n.chapter, topic: n.topic === "" ? { $in: ["", null] } : n.topic })) };
  for (const pool of POOLS) {
    const filter = pool === "pyqs" ? pyqFilter(bank, subject) : otherFilter(subject);
    const rows = await db.collection("questions").aggregate<{ _id: { answerType: string; difficulty: string }; n: number }>([
      { $match: { $and: [place, filter] } as Document },
      { $group: { _id: { answerType: "$answerType", difficulty: "$difficulty" }, n: { $sum: 1 } } },
    ], { maxTimeMS: 10000 }).toArray();
    for (const r of rows) {
      for (const tally of [counts[pool], counts.all]) {
        tally.total += r.n;
        tally.byType[r._id.answerType] = (tally.byType[r._id.answerType] ?? 0) + r.n;
        tally.byDifficulty[r._id.difficulty] = (tally.byDifficulty[r._id.difficulty] ?? 0) + r.n;
      }
    }
  }
  return counts;
}

/** The learning page's whole answer for one bank node. */
export async function resolveBankNode(db: Db, node: BankNode, bank: QuestionBank | null) {
  const textbook = await nodeTextbook(db, node);
  const subject = schoolSubject(node.subject) as SchoolSubject;
  const standard = node.standard === "11" ? "11th" : "12th";
  let questions: { status: "available" | "none" | "no-bank" | "ambiguous"; counts: Awaited<ReturnType<typeof questionCounts>> | null };
  if (!bank) questions = { status: "no-bank", counts: null };
  else if (textbook.mapping?.reason === "whitespace-collision") questions = { status: "ambiguous", counts: null };
  else {
    // The bank's own spellings when the import recorded them; else the label as shown.
    const stored = textbook.rawLabels?.length ? textbook.rawLabels.map((r) => ({ standard, chapter: r.chapter, topic: r.topic }) as StoredNode) : [{ standard, chapter: node.chapter, topic: node.topic } as StoredNode];
    const counts = await questionCounts(db, bank, subject, stored);
    questions = { status: counts.all.total ? "available" : "none", counts };
  }
  return {
    // explainable: AI Learning's explanation can be grounded in the node's evidence passages or its verified, indexed section(s).
    textbook: { status: textbook.status, mapping: textbook.mapping, chapters: textbook.chapters, sections: textbook.sections, explainable: textbook.mapping?.layer === "evidence" || groundingSections(textbook).length > 0 },
    questions: { ...questions, filters: { subject, standard, chapter: node.chapter, topic: node.topic || null, pools: ["pyqs", "others", "all"], types: [...TYPES], difficulties: [...DIFFICULTIES], practicePool: "pyqs" } },
  };
}

// ─── official units ────────────────────────────────────────────────────────

/** An official unit with its verified textbook sections and bank topics. Its program must be the asker's. */
export async function resolveOfficialUnit(db: Db, unitId: string, program: Program, bank: QuestionBank | null) {
  const mappings = db.collection(MAPPINGS);
  const unit = await mappings.findOne({ kind: "node", identity: unitId, "data.layer": "official-unit" }, { projection: { _id: 0 }, maxTimeMS: 5000 });
  if (!unit) return { status: "unknown-unit" as const };
  const data = unit.data as { program: Program; title: string; number: number; textbookStatus: string; bankStatus: string };
  if (data.program !== program) return { status: "other-program" as const };
  const [sections, bankRecords] = await Promise.all([
    mappings.find({ kind: "mapping", versionId: unit.versionId, "data.layer": "unit-textbook", "data.unitId": unitId }, { projection: { _id: 0, reviewStatus: 1, data: 1 }, maxTimeMS: 5000 }).toArray(),
    mappings.find({ kind: "mapping", versionId: unit.versionId, "data.layer": "unit-bank", "data.units.unitId": unitId }, { projection: { _id: 0, reviewStatus: 1, data: 1 }, maxTimeMS: 5000 }).toArray(),
  ]);
  const bankNodes = bankRecords.map((r) => {
    const link = (r.data.units as { unitId: string; status: string }[]).find((u) => u.unitId === unitId)!;
    return { status: link.status, node: r.data.bank as StoredNode & { subject: string }, rawLabels: r.data.rawLabels as { chapter: string; topic: string }[] };
  });
  const verifiedNodes = bankNodes.filter((n) => n.status === "verified");
  const subject = unit.subject as SchoolSubject;
  const counts = bank ? await questionCounts(db, bank, subject, verifiedNodes.flatMap((n) => n.rawLabels.map((r) => ({ standard: n.node.standard, chapter: r.chapter, topic: r.topic })))) : null;
  return {
    status: "ok" as const,
    unit: { id: unitId, versionId: unit.versionId, subject, number: data.number, title: data.title, textbookStatus: data.textbookStatus, bankStatus: data.bankStatus },
    sections: sections.map((s) => ({ status: s.reviewStatus as string, ...(s.data as object) })) as (Section & Record<string, unknown>)[],
    bankNodes: bankNodes.map(({ status, node }) => ({ status, node })),
    questions: counts,
  };
}
