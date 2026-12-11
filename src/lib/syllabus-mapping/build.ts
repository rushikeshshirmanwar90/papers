import { createHash } from "node:crypto";
import { chapterLabel, containsPhrase, isGeneric, overlap, sameWords, significant, squash, words } from "./match";

// Builds the ai_syllabus_mappings records from source data. Pure: no database,
// no files, no clock. The import script (scripts/syllabus-mapping.mts) gathers
// the inputs and writes the records; tests call this directly.
//
// Three layers, each kept apart by versionId so JEE and NEET never share one:
//
//   official unit  → NCERT section   (versionId = official version, e.g. jee-main-2027@sha256:…)
//   official unit  → bank topic      (same official versionId)
//   bank node      → NCERT section   (versionId = "unversioned:JEE" / "unversioned:NEET",
//                                      identity = the app's node ID, see learning-node.ts)
//
// Evidence rules (the only ways a link becomes "verified"):
//   - unit → section: the section heading occurs as a phrase (2+ significant
//     words) in exactly one unit's official text in that version and subject.
//     The same phrase in two units is "ambiguous"; word overlap is "candidate".
//   - bank chapter → NCERT chapter: same words as the NCERT chapter name, in
//     the same subject and class, in a book listed for that exam.
//   - bank topic → section: same words as one section heading of that chapter,
//     or a reviewed mapping. Phrase containment or overlap is "candidate".
//   - unit → bank topic: the topic's verified section belongs to exactly one
//     unit, or the topic label occurs as a phrase in exactly one unit's text.
// Nothing semantic or fuzzy is ever "verified".

export type Program = "JEE" | "NEET";
export type LinkStatus = "verified" | "candidate" | "ambiguous";
export type RecordStatus = "verified" | "partial" | "candidate" | "ambiguous" | "unmapped";

export interface OfficialVersion {
  versionId: string;
  /** Which program's students and books this version is for. Explicit, never inferred from a student. */
  program: Program;
  exam: string;
  year: number;
  sourceSha256: string;
  units: OfficialUnit[];
}

export interface OfficialUnit {
  id: string;
  subject: string;
  number: number;
  title: string;
  text: string;
  pageStart: number;
  pageEnd: number;
}

export interface TextbookSection {
  bookId: string;
  bookCodes: string[];
  bookTitle: string;
  standard: "11th" | "12th";
  subject: string;
  exams: string[];
  chapterNumber: number;
  chapter: string;
  code: string;
  part: number | null;
  pdfPath: string | null;
  sectionNumber: string;
  section: string;
  /** Characters of stored section text. */
  chars: number;
  /** The stored text passes the existing retrieval quality checks (textbook-context.ts). */
  retrievable: boolean;
  flags: string[];
}

export interface PageIndex {
  [code: string]: { sha256: string; pages: number; unreadablePages: number[]; headings: { number: string; text: string; page: number }[] };
}

export interface BankCell {
  /** As stored: Physics, Chemistry, Mathematics, Biology, Botany or Zoology. */
  subject: string;
  standard: "11th" | "12th";
  chapter: string;
  topic: string;
}

/** A mapping a person has reviewed against the stored textbook (textbook-mappings.ts). */
export interface ReviewedLink {
  id: string;
  subject: string;
  standard: "11th" | "12th";
  /** Bank chapter labels this review covers. */
  chapters: string[];
  topic: string;
  code: string;
  sectionNumber: string;
  reviewedOn: string;
  source: string;
}

export interface Inputs {
  versions: OfficialVersion[];
  sections: TextbookSection[];
  pages: PageIndex;
  bank: BankCell[];
  reviewed: ReviewedLink[];
  /** Subjects each program studies (school.ts PROGRAM_INFO). */
  programSubjects: Record<Program, readonly string[]>;
}

export interface MappingRecord {
  kind: "node" | "mapping";
  identity: string;
  versionId: string;
  synthetic: false;
  standard: string | null;
  subject: string;
  reviewStatus: string;
  sourceHash: string;
  data: Record<string, unknown>;
}

export const BUILDER = "syllabus-mapping-v1";
export const BANK_VERSION = (program: Program) => `unversioned:${program}`;

/** Botany and Zoology are Biology everywhere else in the app (evidence.mjs questionCopy). */
export const schoolSubject = (subject: string) => (subject === "Botany" || subject === "Zoology" ? "Biology" : subject);
const classOf = (standard: string) => (standard === "11th" ? "11" : "12");
const examCode = (program: Program) => program.toLowerCase();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The app's node ID for a bank cell (learning-node.ts nodeId; intelligence.mjs identity). */
export const bankNodeId = (program: Program, subject: string, standard: string, chapter: string, topic: string) =>
  JSON.stringify([BANK_VERSION(program), subject, classOf(standard), chapter, topic, ""]);
export const bankKey = (subject: string, standard: string, chapter: string, topic: string) => `bank:${JSON.stringify([subject, classOf(standard), chapter, topic])}`;

function sectionRef(s: TextbookSection, pages: PageIndex) {
  return {
    book: { codes: s.bookCodes, title: s.bookTitle, class: classOf(s.standard), subject: s.subject, part: s.part },
    chapter: { number: s.chapterNumber, name: s.chapter, code: s.code, pdf: s.pdfPath },
    section: { number: s.sectionNumber, name: s.section },
    pages: pageRange(s, pages),
    extracted: s.chars > 0,
    indexed: s.retrievable,
    qualityFlags: s.flags,
  };
}

/** Where a section starts and ends in its chapter PDF, only when the number and the heading text both agree. */
export function pageRange(s: TextbookSection, pages: PageIndex) {
  const pdf = pages[s.code];
  if (!pdf) return null;
  const ordered = pdf.headings;
  const at = ordered.findIndex((h) => {
    if (h.number !== s.sectionNumber) return false;
    const a = words(h.text), b = words(s.section);
    const n = Math.min(a.length, b.length);
    return sameWords(h.text, s.section) || (n >= 2 && a.slice(0, n).join(" ") === b.slice(0, n).join(" "));
  });
  if (at < 0) return null;
  const next = ordered.slice(at + 1).find((h) => h.number !== s.sectionNumber);
  return { start: ordered[at].page, end: next ? next.page : pdf.pages, basis: "chapter-pdf", pdfSha256: pdf.sha256 };
}

const recordStatus = (links: { status: LinkStatus }[]): RecordStatus => {
  const has = (s: LinkStatus) => links.some((l) => l.status === s);
  if (!links.length) return "unmapped";
  if (has("verified")) return links.every((l) => l.status === "verified") ? "verified" : "partial";
  return has("ambiguous") ? "ambiguous" : "candidate";
};

// ─── official unit → NCERT section ─────────────────────────────────────────

function unitTextbookLinks(version: OfficialVersion, sections: TextbookSection[]) {
  const exam = examCode(version.program);
  const links: { unit: OfficialUnit; section: TextbookSection; status: LinkStatus; evidence: Record<string, unknown>; alternatives: string[] }[] = [];
  const unitWords = new Map(version.units.map((u) => [u.id, words(`${u.title}. ${u.text}`)]));
  const usable = sections.filter((s) => s.exams.includes(exam) && !isGeneric(s.section));
  const unitsFor = (subject: string) => version.units.filter((u) => u.subject === subject);
  // Units whose official text names each section heading as a phrase.
  const named = new Map(usable.map((s) => {
    const phrase = words(s.section);
    return [s, significant(phrase).length >= 2 ? unitsFor(s.subject).filter((u) => containsPhrase(unitWords.get(u.id)!, phrase)) : []] as const;
  }));
  // A heading phrase alone can be generic ("Physical Properties" heads a
  // section in several organic chapters). It verifies only inside a chapter
  // that is independently tied to the unit: the unit's text names the
  // chapter, the chapter's name contains the unit title, or the unit names two
  // or more different headings of that chapter.
  const headingsNamed = new Map<string, Set<string>>();
  for (const [s, units] of named) for (const u of units) headingsNamed.set(`${u.id}#${s.code}`, (headingsNamed.get(`${u.id}#${s.code}`) ?? new Set()).add(words(s.section).join(" ")));
  const tied = new Set<string>();
  for (const u of version.units) {
    for (const s of usable) {
      if (s.subject !== u.subject) continue;
      const key = `${u.id}#${s.code}`;
      const chapterNamed = containsPhrase(unitWords.get(u.id)!, words(chapterLabel(s.chapter).parent ?? s.chapter));
      const titleInChapter = significant(words(u.title)).length > 0 && containsPhrase(words(s.chapter), words(u.title));
      // "Dual Nature of Matter and Radiation" ↔ "Dual Nature of Radiation and Matter".
      const sameTerms = sameSet(significant(words(u.title)), significant(words(s.chapter)));
      if (chapterNamed || titleInChapter || sameTerms || (headingsNamed.get(key)?.size ?? 0) >= 2) tied.add(key);
    }
  }
  const unmatched: TextbookSection[] = [];
  for (const section of usable) {
    const all = named.get(section)!;
    if (!all.length) {
      unmatched.push(section);
      continue;
    }
    const strong = all.filter((u) => tied.has(`${u.id}#${section.code}`));
    for (const unit of all) {
      const status: LinkStatus = !strong.includes(unit) ? "candidate" : strong.length === 1 ? "verified" : "ambiguous";
      links.push({
        unit, section, status,
        evidence: { rule: status === "candidate" ? "heading-phrase-outside-tied-chapter" : "heading-phrase-in-official-text", heading: section.section },
        alternatives: all.filter((u) => u !== unit).map((u) => u.id),
      });
    }
  }
  // Weaker evidence inside a tied chapter only ever proposes a candidate for
  // review; outside one, nothing is proposed.
  for (const section of unmatched) {
    const near = version.units.filter((u) => u.subject === section.subject && tied.has(`${u.id}#${section.code}`) && overlap(unitWords.get(u.id)!, section.section) >= 0.6);
    for (const unit of near) {
      links.push({ unit, section, status: "candidate", evidence: { rule: "heading-word-overlap-in-tied-chapter", heading: section.section, overlap: Math.round(overlap(unitWords.get(unit.id)!, section.section) * 100) / 100 }, alternatives: near.filter((u) => u !== unit).map((u) => u.id) });
    }
  }
  return links;
}

// ─── bank node → NCERT section ─────────────────────────────────────────────

interface ChapterLink { status: LinkStatus; scope: "chapter" | "part"; chapters: TextbookSection[][]; rule: string }

function chapterLink(label: string, scope: TextbookSection[][]): ChapterLink | null {
  const { whole, parent } = chapterLabel(label);
  const named = (name: string) => scope.filter((c) => sameWords(c[0].chapter, name));
  const exact = named(whole);
  if (exact.length === 1) return { status: "verified", scope: "chapter", chapters: exact, rule: "chapter-name-equal" };
  if (exact.length > 1) return { status: "ambiguous", scope: "chapter", chapters: exact, rule: "chapter-name-equal" };
  if (!parent) {
    // "Semiconductor Electronics" is the short title of "Semiconductor
    // Electronics: Materials, Devices and Simple Circuits": the whole chapter.
    const short = scope.filter((c) => sameWords(chapterLabel(c[0].chapter).parent ?? "", whole));
    if (short.length === 1) return { status: "verified", scope: "chapter", chapters: short, rule: "chapter-short-title-equal" };
    if (short.length > 1) return { status: "ambiguous", scope: "chapter", chapters: short, rule: "chapter-short-title-equal" };
  }
  if (parent) {
    // "Organic Chemistry: Isomerism" is a part of the NCERT chapter named
    // "Organic Chemistry" or "Organic Chemistry: …"; topics need their own evidence.
    const parts = scope.filter((c) => sameWords(c[0].chapter, parent) || sameWords(chapterLabel(c[0].chapter).parent ?? "", parent));
    if (parts.length === 1) return { status: "verified", scope: "part", chapters: parts, rule: "chapter-part-of" };
    if (parts.length > 1) return { status: "ambiguous", scope: "part", chapters: parts, rule: "chapter-part-of" };
  }
  // "Matrices and Determinants": every part is an NCERT chapter name.
  const pieces = whole.split(/\s+and\s+/i);
  if (pieces.length > 1) {
    const each = pieces.map(named);
    if (each.every((m) => m.length === 1)) return { status: "verified", scope: "chapter", chapters: each.map((m) => m[0]), rule: "chapter-names-joined" };
  }
  return null;
}

function bankTextbook(program: Program, cells: BankCell[], sections: TextbookSection[], pages: PageIndex, reviewed: ReviewedLink[]) {
  const exam = examCode(program);
  // Group cells by the whitespace-normalized node. Two stored spellings of
  // one node can't be told apart by a student, so they are ambiguous.
  const groups = new Map<string, { subject: string; standard: "11th" | "12th"; chapter: string; topic: string; raw: BankCell[] }>();
  for (const cell of cells) {
    const subject = schoolSubject(cell.subject);
    const node = { subject, standard: cell.standard, chapter: squash(cell.chapter), topic: squash(cell.topic) };
    const key = JSON.stringify(node);
    const group = groups.get(key) ?? { ...node, raw: [] };
    group.raw.push(cell);
    groups.set(key, group);
  }
  const chaptersOf = new Map<string, TextbookSection[][]>();
  const scopeFor = (subject: string, standard: string) => {
    const key = `${subject}|${standard}`;
    if (!chaptersOf.has(key)) {
      const byCode = new Map<string, TextbookSection[]>();
      for (const s of sections) if (s.subject === subject && s.standard === standard && s.exams.includes(exam)) byCode.set(s.code, [...(byCode.get(s.code) ?? []), s]);
      chaptersOf.set(key, [...byCode.values()]);
    }
    return chaptersOf.get(key)!;
  };

  return [...groups.values()].map((node) => {
    const id = bankNodeId(program, node.subject, node.standard, node.chapter, node.topic);
    const base = { id, node, rawLabels: node.raw.map((c) => ({ subject: c.subject, chapter: c.chapter, topic: c.topic })) };
    const spellings = new Set(node.raw.map((c) => `${c.chapter}\u0000${c.topic}`));
    if (spellings.size > 1) return { ...base, status: "ambiguous" as RecordStatus, reason: "whitespace-collision", chapters: [], sections: [] };

    const review = reviewed.find((r) => r.subject === node.subject && r.standard === node.standard && r.chapters.includes(node.chapter) && r.topic === node.topic);
    const scope = scopeFor(node.subject, node.standard);
    if (review) {
      const section = scope.flat().find((s) => s.code === review.code && s.sectionNumber === review.sectionNumber);
      if (section) {
        return { ...base, status: "verified" as RecordStatus, reason: "reviewed", chapters: [chapterRef(section, "verified", "reviewed")],
          sections: [{ ...sectionRef(section, pages), status: "verified" as LinkStatus, evidence: { rule: "reviewed-mapping", review: review.id, reviewedOn: review.reviewedOn, source: review.source } }] };
      }
    }
    const link = chapterLink(node.chapter, scope);
    if (!link) return { ...base, status: "unmapped" as RecordStatus, reason: "no-ncert-chapter", chapters: [], sections: [] };
    const chapters = link.chapters.map((c) => chapterRef(c[0], link.status, link.rule));
    if (link.status === "ambiguous") return { ...base, status: "ambiguous" as RecordStatus, reason: "chapter-ambiguous", chapters, sections: [] };
    const inChapter = link.chapters.flat();

    if (!node.topic) {
      if (link.scope === "part") return { ...base, status: "partial" as RecordStatus, reason: "chapter-part-without-topic", chapters, sections: [] };
      const whole = inChapter.filter((s) => !isGeneric(s.section));
      return { ...base, status: "verified" as RecordStatus, reason: "whole-chapter", chapters,
        sections: whole.map((s) => ({ ...sectionRef(s, pages), status: "verified" as LinkStatus, evidence: { rule: "whole-chapter", chapterRule: link.rule } })) };
    }
    const exact = inChapter.filter((s) => sameWords(s.section, node.topic));
    if (exact.length === 1) return { ...base, status: "verified" as RecordStatus, reason: "section-name-equal", chapters, sections: [{ ...sectionRef(exact[0], pages), status: "verified" as LinkStatus, evidence: { rule: "section-name-equal" } }] };
    if (exact.length > 1) return { ...base, status: "ambiguous" as RecordStatus, reason: "section-ambiguous", chapters, sections: exact.map((s) => ({ ...sectionRef(s, pages), status: "ambiguous" as LinkStatus, evidence: { rule: "section-name-equal" } })) };

    const topicWords = words(node.topic);
    const candidates = inChapter.filter((s) => {
      if (isGeneric(s.section)) return false;
      const heading = words(s.section);
      const phrase = significant(heading).length >= 2 && containsPhrase(topicWords, heading) || significant(topicWords).length >= 2 && containsPhrase(heading, topicWords);
      return phrase || overlap(topicWords, s.section) >= 0.6 && overlap(heading, node.topic) >= 0.5;
    });
    return { ...base, status: "partial" as RecordStatus, reason: candidates.length ? "section-candidates" : "chapter-only", chapters,
      sections: candidates.map((s) => ({ ...sectionRef(s, pages), status: "candidate" as LinkStatus, evidence: { rule: "section-phrase-or-overlap" } })) };
  });
}

const chapterRef = (s: TextbookSection, status: LinkStatus, rule: string) => ({
  status, rule, book: { codes: s.bookCodes, title: s.bookTitle, class: classOf(s.standard), subject: s.subject, part: s.part },
  chapter: { number: s.chapterNumber, name: s.chapter, code: s.code, pdf: s.pdfPath },
});

// ─── official unit → bank topic ────────────────────────────────────────────

type BankTextbook = ReturnType<typeof bankTextbook>[number];

function unitBank(version: OfficialVersion, nodes: BankTextbook[], unitLinks: ReturnType<typeof unitTextbookLinks>) {
  const owner = new Map<string, Set<string>>(); // "code#section" → verified unit ids
  const chapterUnits = new Map<string, Set<string>>(); // code → units with any verified section there
  for (const l of unitLinks.filter((l) => l.status === "verified")) {
    const key = `${l.section.code}#${l.section.sectionNumber}`;
    owner.set(key, (owner.get(key) ?? new Set()).add(l.unit.id));
    chapterUnits.set(l.section.code, (chapterUnits.get(l.section.code) ?? new Set()).add(l.unit.id));
  }
  const unitWords = new Map(version.units.map((u) => [u.id, words(`${u.title}. ${u.text}`)]));
  return nodes.map((n) => {
    const units = version.units.filter((u) => u.subject === n.node.subject);
    const strong = new Map<string, Record<string, unknown>>();
    for (const s of n.sections.filter((s) => s.status === "verified")) {
      for (const unit of owner.get(`${s.chapter.code}#${s.section.number}`) ?? []) strong.set(unit, { rule: "verified-section", section: `${s.chapter.code} ${s.section.number}` });
    }
    const topicPhrase = words(n.node.topic);
    if (significant(topicPhrase).length >= 2) {
      for (const u of units) if (!strong.has(u.id) && containsPhrase(unitWords.get(u.id)!, topicPhrase)) strong.set(u.id, { rule: "topic-phrase-in-official-text", topic: n.node.topic });
    }
    let links: { unitId: string; status: LinkStatus; evidence: Record<string, unknown> }[];
    if (n.status === "ambiguous" && n.reason === "whitespace-collision") links = [];
    else if (strong.size) links = [...strong].map(([unitId, evidence]) => ({ unitId, status: strong.size === 1 ? "verified" : "ambiguous", evidence }));
    else {
      // The node's NCERT chapter belongs to one unit only: a candidate, never verified.
      const via = new Set(n.chapters.filter((c) => c.status === "verified").flatMap((c) => [...(chapterUnits.get(c.chapter.code) ?? [])]));
      links = [...via].map((unitId) => ({ unitId, status: "candidate" as LinkStatus, evidence: { rule: "ncert-chapter-of-unit", chapters: n.chapters.map((c) => c.chapter.code) } }));
    }
    return { node: n, links, status: recordStatus(links) };
  });
}

// ─── records and report ────────────────────────────────────────────────────

export function buildMappings(input: Inputs) {
  const records: MappingRecord[] = [];
  const push = (r: Omit<MappingRecord, "synthetic" | "sourceHash">) => records.push({ ...r, synthetic: false, sourceHash: hash([BUILDER, r]) });
  const report: Record<string, unknown> = { builder: BUILDER, versions: {}, bank: {} };

  const bankByProgram = {} as Record<Program, BankTextbook[]>;
  for (const program of ["JEE", "NEET"] as Program[]) {
    const allowed = input.programSubjects[program];
    const cells = input.bank.filter((c) => allowed.includes(schoolSubject(c.subject)));
    const nodes = bankTextbook(program, cells, input.sections, input.pages, input.reviewed);
    bankByProgram[program] = nodes;
    for (const n of nodes) {
      push({ kind: "mapping", identity: n.id, versionId: BANK_VERSION(program), standard: classOf(n.node.standard), subject: n.node.subject, reviewStatus: n.status,
        data: { layer: "bank-textbook", builder: BUILDER, node: n.node, rawLabels: n.rawLabels, status: n.status, reason: n.reason, chapters: n.chapters, sections: n.sections } });
    }
    (report.bank as Record<string, unknown>)[program] = { nodes: nodes.length, ...tally(nodes.map((n) => n.status)), reasons: tallyBy(nodes.map((n) => n.reason)) };
  }

  for (const version of input.versions) {
    const links = unitTextbookLinks(version, input.sections);
    for (const l of links) {
      push({ kind: "mapping", identity: `textbook:${l.unit.id}:${l.section.code}:${l.section.sectionNumber}`, versionId: version.versionId, standard: classOf(l.section.standard), subject: l.unit.subject, reviewStatus: l.status,
        data: { layer: "unit-textbook", builder: BUILDER, unitId: l.unit.id, ...sectionRef(l.section, input.pages), evidence: l.evidence, alternatives: l.alternatives } });
    }
    const bankLinks = unitBank(version, bankByProgram[version.program], links);
    for (const b of bankLinks) {
      const n = b.node.node;
      push({ kind: "mapping", identity: bankKey(n.subject, n.standard, n.chapter, n.topic), versionId: version.versionId, standard: classOf(n.standard), subject: n.subject, reviewStatus: b.status,
        data: { layer: "unit-bank", builder: BUILDER, bank: n, rawLabels: b.node.rawLabels, units: b.links } });
    }
    const units = version.units.map((unit) => {
      const own = links.filter((l) => l.unit.id === unit.id);
      const bank = bankLinks.flatMap((b) => b.links.filter((l) => l.unitId === unit.id).map((l) => ({ ...l, node: b.node.node })));
      const textbook = recordStatus(own);
      const bankStatus = recordStatus(bank);
      const verifiedSections = own.filter((l) => l.status === "verified");
      push({ kind: "node", identity: unit.id, versionId: version.versionId, standard: null, subject: unit.subject, reviewStatus: "source-audited",
        data: { layer: "official-unit", builder: BUILDER, exam: version.exam, year: version.year, program: version.program, number: unit.number, title: unit.title,
          source: { sha256: version.sourceSha256, pageStart: unit.pageStart, pageEnd: unit.pageEnd },
          textbookStatus: textbook, bankStatus,
          counts: { verifiedSections: verifiedSections.length, indexedSections: verifiedSections.filter((l) => l.section.retrievable).length, candidateSections: own.filter((l) => l.status === "candidate").length, ambiguousSections: own.filter((l) => l.status === "ambiguous").length,
            verifiedBankNodes: bank.filter((l) => l.status === "verified").length, candidateBankNodes: bank.filter((l) => l.status === "candidate").length, ambiguousBankNodes: bank.filter((l) => l.status === "ambiguous").length } } });
      return { id: unit.id, subject: unit.subject, number: unit.number, title: unit.title, textbook, bank: bankStatus, verifiedSections: verifiedSections.length, indexedSections: verifiedSections.filter((l) => l.section.retrievable).length, verifiedBankNodes: bank.filter((l) => l.status === "verified").length };
    });
    (report.versions as Record<string, unknown>)[version.versionId] = {
      program: version.program, units: units.length,
      textbook: tally(units.map((u) => u.textbook)), bank: tally(units.map((u) => u.bank)),
      unitLinks: tally(links.map((l) => l.status)), bankLinks: tally(bankLinks.map((b) => b.status)), detail: units,
    };
  }
  const identities = new Set<string>();
  for (const r of records) {
    const key = `${r.kind}\u0000${r.identity}\u0000${r.versionId}`;
    if (identities.has(key)) throw new Error(`Duplicate mapping identity: ${r.identity} (${r.versionId})`);
    identities.add(key);
  }
  return { records, report };
}

const sameSet = (a: string[], b: string[]) => {
  const x = new Set(a), y = new Set(b);
  return x.size > 0 && x.size === y.size && [...x].every((w) => y.has(w));
};
const tally = (values: string[]) => values.reduce<Record<string, number>>((t, v) => ((t[v] = (t[v] ?? 0) + 1), t), {});
const tallyBy = tally;
