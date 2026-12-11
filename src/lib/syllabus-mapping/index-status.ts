import type { TextbookSection } from "./build";

// Index status of the textbook references in ai_syllabus_mappings, recomputed from the textbook text
// as it is stored now. The mapping import (build.ts sectionRef) records three derived fields per
// reference: indexed (the text passes the retrieval checks, sources.ts "retrievable"), extracted (any
// text is stored) and qualityFlags. They go stale when textbook text is repaired after the import.
// This module recomputes only those fields, with the import's own rule, and never touches identities,
// link statuses, evidence or any other mapping data.

export type DerivedFields = { indexed: boolean; extracted: boolean; qualityFlags: string[] };
type Ref = { chapter?: { code?: string }; section?: { number?: string; name?: string }; indexed?: boolean; extracted?: boolean; qualityFlags?: string[] };
type MappingData = Ref & { layer?: string; unitId?: string; sections?: Ref[]; counts?: { indexedSections?: number } & Record<string, unknown>; [key: string]: unknown };
export type MappingDoc = { _id: unknown; kind: string; reviewStatus?: string; data: MappingData };
export type FieldChange = { _id: unknown; layer: string; path: string; identity: Record<string, unknown>; from: unknown; to: unknown };

/** A reference names one stored section by chapter code, section number and section name, all exact. */
export const sectionKey = (code: unknown, number: unknown, name: unknown) => JSON.stringify([String(code ?? ""), String(number ?? ""), String(name ?? "")]);

/** The derived fields of every stored section; a key held by two sections is left out (never indexed). */
export function sectionStatus(sections: TextbookSection[]) {
  const status = new Map<string, DerivedFields>();
  const seen = new Map<string, number>();
  for (const s of sections) {
    const key = sectionKey(s.code, s.sectionNumber, s.section);
    seen.set(key, (seen.get(key) ?? 0) + 1);
    status.set(key, { indexed: s.retrievable, extracted: s.chars > 0, qualityFlags: s.flags });
  }
  for (const [key, n] of seen) if (n > 1) status.delete(key);
  return status;
}

/** What a reference's derived fields should be. A reference to no (or no single) stored section is not indexed. */
export function expectedFields(ref: Ref, status: Map<string, DerivedFields>): DerivedFields & { found: boolean } {
  const found = status.get(sectionKey(ref.chapter?.code, ref.section?.number, ref.section?.name));
  return found ? { ...found, found: true } : { indexed: false, extracted: false, qualityFlags: ["section-not-found"], found: false };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function refChanges(doc: MappingDoc, layer: string, prefix: string, ref: Ref, status: Map<string, DerivedFields>, changes: FieldChange[]) {
  const want = expectedFields(ref, status);
  const identity = { [`${prefix}chapter.code`]: ref.chapter?.code, [`${prefix}section.number`]: ref.section?.number, [`${prefix}section.name`]: ref.section?.name };
  for (const field of ["indexed", "extracted", "qualityFlags"] as const) {
    if (!same(ref[field], want[field])) changes.push({ _id: doc._id, layer, path: `${prefix}${field}`, identity, from: ref[field] ?? null, to: want[field] });
  }
}

/**
 * Every derived field that differs from the stored text: bank-textbook data.sections[i], unit-textbook
 * data, and official-unit data.counts.indexedSections (its verified unit-textbook links that are
 * indexed, computed after their own refresh, exactly as the import counts them).
 */
export function indexChanges(docs: MappingDoc[], status: Map<string, DerivedFields>) {
  const changes: FieldChange[] = [];
  const indexedAfter = new Map<string, number>();
  for (const doc of docs) {
    const layer = doc.data?.layer;
    if (doc.kind === "mapping" && layer === "bank-textbook") {
      (doc.data.sections ?? []).forEach((ref: Ref, i: number) => refChanges(doc, layer, `data.sections.${i}.`, ref, status, changes));
    } else if (doc.kind === "mapping" && layer === "unit-textbook") {
      refChanges(doc, layer, "data.", doc.data, status, changes);
      const unit = String(doc.data.unitId ?? "");
      if (doc.reviewStatus === "verified" && expectedFields(doc.data, status).indexed) indexedAfter.set(unit, (indexedAfter.get(unit) ?? 0) + 1);
    }
  }
  for (const doc of docs) {
    if (doc.kind !== "node" || doc.data?.layer !== "official-unit" || !doc.data.counts) continue;
    const want = indexedAfter.get((doc as unknown as { identity: string }).identity) ?? 0;
    if (doc.data.counts.indexedSections !== want) {
      changes.push({ _id: doc._id, layer: "official-unit", path: "data.counts.indexedSections", identity: {}, from: doc.data.counts.indexedSections, to: want });
    }
  }
  return changes;
}

/** A mapping document with its derived index fields removed: what must not change during a refresh. */
export function withoutDerived(doc: MappingDoc) {
  const strip = (ref: Ref) => { const { indexed, extracted, qualityFlags, ...rest } = ref; void indexed; void extracted; void qualityFlags; return rest; };
  const data = { ...doc.data };
  if (data.layer === "bank-textbook") data.sections = (data.sections ?? []).map(strip);
  if (data.layer === "unit-textbook") return { ...doc, data: strip(data) };
  if (data.layer === "official-unit" && data.counts) data.counts = { ...data.counts, indexedSections: undefined };
  return { ...doc, data };
}
