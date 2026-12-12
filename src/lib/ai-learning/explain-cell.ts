import type { Db } from 'mongodb';
import { HttpError } from '@/lib/http';
import { explanationEvidence, explanationSections, programOfVersion, readNodeId, type BankNode } from '@/lib/syllabus-mapping/resolve';
import { schoolSubject } from '@/lib/syllabus-mapping/build';
import { outOfSyllabus } from '@/lib/exam-scope';
import { explain, EXPLAIN_MODES, type ExplainMode, type ExplainOptions } from './explain';
import { combineContexts, passageContext, retrieveTextbookContext, type TextbookContext } from './textbook-context';

// One topic's explanation, found the same way whoever asks: a student on the Learn page
// (handler.ts) or the background job that prepares it ahead (quest-ai/jobs.ts). Both
// must build the same area and context, or they would store under different ids and the
// student would wait for a second generation of what the job already made.

export const LEVELS = ['Foundation', 'Developing', 'Proficient', 'Advanced'] as const;
export type Level = (typeof LEVELS)[number];
export const isLevel = (v: unknown): v is Level => LEVELS.includes(v as Level);
export const isMode = (v: unknown): v is ExplainMode => EXPLAIN_MODES.includes(v as ExplainMode);

export type CellArea = { key: string; title: string; subject: string; chapter: string; topic: string; standard: string; understanding: { name: string } | null; exam?: string | null };

/** The study area a background job explains: only curriculum names and a level, never a student. */
export function areaOfNode(cell: string, node: BankNode, level: Level | null): CellArea {
  return { key: cell, title: node.topic || node.chapter, subject: node.subject, chapter: node.chapter, topic: node.topic, standard: node.standard, understanding: level ? { name: level } : null, exam: programOfVersion(node.version) };
}

/** The NCERT evidence for a topic, or null for a general explanation. */
export async function contextFor(db: Db, node: BankNode | null, area: CellArea, subtopic?: string): Promise<TextbookContext | null> {
  // Topic evidence first: the NCERT passages that teach the topic, taken straight from the PDFs and
  // found by search whatever heading they sit under (a topic spread over several sections gets them all).
  const found = node ? await explanationEvidence(db, node) : null;
  const evidence = found ? passageContext(found.passages, found.facts) : null;
  if (evidence) return evidence;
  // Otherwise bank labels are not NCERT names ("1 Motion in a Plane: Vectors"). A verified syllabus
  // mapping names the NCERT section(s) by number instead: a primary section and, when it also matches, a second one.
  const mapped = node ? await explanationSections(db, node) : [];
  // NCERT books are per school subject: Botany and Zoology topics read the Biology book.
  const book = { exam: area.exam || '', standard: area.standard, subject: schoolSubject(area.subject) };
  // No reliable textbook section (422): a general explanation, labelled as one, rather than none.
  const unreliable = (error: unknown) => { if (error instanceof HttpError && error.status === 422) return null; throw error; };
  return mapped.length
    ? combineContexts((await Promise.all(mapped.map(m => retrieveTextbookContext({ ...book, chapter: { number: m.chapterNumber }, topic: { number: m.sectionNumber } }, db).catch(unreliable))))
      .filter((c): c is TextbookContext => !!c))
    : await retrieveTextbookContext({ ...book, chapter: area.chapter, topic: area.topic, subtopic: subtopic || undefined }, db).catch(unreliable);
}

/** Reads a learning cell and refuses one outside the exams' syllabus. */
export function nodeOfCell(cell: string): BankNode {
  const parsed = readNodeId(cell);
  if (parsed.status !== 'ok') throw new HttpError(404, 'Choose a topic from your syllabus.');
  if (outOfSyllabus(`${parsed.node.standard}th`, parsed.node.chapter, parsed.node.topic)) throw new HttpError(404, 'Choose a topic from your syllabus.');
  return parsed.node;
}

/** A topic's explanation for a job: stored at once if it exists, else generated (no student limits) and stored. */
export async function explainCellForJob(db: Db, cell: string, level: Level | null, mode: ExplainMode, opts: ExplainOptions = {}) {
  const node = nodeOfCell(cell);
  const area = areaOfNode(cell, node, level);
  const context = await contextFor(db, node, area);
  return explain('job', area, mode, context, fetch, db, 'batch', opts);
}
