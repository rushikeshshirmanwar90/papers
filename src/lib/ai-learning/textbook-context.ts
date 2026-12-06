import { createHash } from 'node:crypto';
import type { Db, Document } from 'mongodb';
import { HttpError } from '@/lib/http';
import { resolveTextbookMapping, mappedVectorPassage } from './textbook-mappings';

type Selector = string | { id?: string; number?: string | number; name?: string; slug?: string };
export type TextbookRequest = { exam: string; standard: string; subject: string; chapter: Selector; topic: Selector; subtopic?: string };
export type TextbookSource = { standard: string; subject: string; chapter: string; chapterNumber: string; topic: string; topicNumber: string; subtopic?: string; field: 'content' | 'text' | 'pdf' };
/** Formulas several worked solutions of the topic use, and terms the book prints in bold (evidence fact sheet). */
export type ContextFacts = { formulas: string[]; keyTerms: string[] };
export type TextbookContext = { passages: string; fingerprint: string; source: TextbookSource; quality: { flags: string[] }; selectedChars: number; related?: TextbookSource[]; facts?: ContextFacts };
export const SOURCE_UNAVAILABLE = 'Reliable textbook material is not available for this topic yet. Please use your class notes or ask your teacher.';
const unavailable = () => new HttpError(422, SOURCE_UNAVAILABLE);
const normal = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const corrupt = /[\uE000-\uF8FF\uFFFD]|(?:[=+×÷]\s*){4,}/;
const MAX_SOURCE = 24000, MAX_PASSAGE = 6000;

// Some NCERT PDFs embed fonts whose glyph codes sit 29 below the real character,
// so extraction yields "WKH" for "the" and "FRPSOH[" for "complex". Only words of
// three or more letters are matched: two-letter forms ("RQ", "EH") collide with
// geometry labels, and none of these shifted words occurs in real prose, formulae
// or abbreviations. Two hits mean at least part of the section is unreadable.
const SHIFTED_WORDS = new Set(['the', 'and', 'for', 'are', 'that', 'with', 'which', 'this', 'from', 'have', 'these', 'such', 'also', 'when', 'into', 'their', 'can', 'its', 'was', 'were', 'been', 'has', 'other', 'between']
  .map(w => [...w].map(c => String.fromCharCode(c.charCodeAt(0) - 29)).join('')));
export function hasScrambledFontEncoding(text: string) {
  let hits = 0;
  // A drop cap keeps the first letter of a paragraph unshifted ("tKH" for "The").
  for (const [, cap, rest] of text.matchAll(/(?<![\p{L}\p{N}])([a-z]?)([A-Z]{2,})(?![\p{L}\p{N}])/gu)) {
    const word = (cap && String.fromCharCode(cap.charCodeAt(0) - 29)) + rest;
    if (word.length >= 3 && SHIFTED_WORDS.has(word) && ++hits >= 2) return true;
  }
  return false;
}

// Explicit IDs/numbers are authoritative. Names are a chapter-scoped fallback,
// never a fuzzy/global search. Regex is escaped and anchored.
function selectorMatch(path: string, selector: Selector, numberField: string): Document {
  const s = typeof selector === 'string' ? { name: selector } : selector;
  if (s.id) return { $expr: { $eq: [{ $toString: `$${path}._id` }, s.id] } };
  const number = s.number ?? (/^\d+(?:\.\d+)*$/.test(s.name || '') ? s.name : undefined);
  if (number !== undefined) return { [`${path}.${numberField}`]: { $in: [String(number), ...(numberField === 'chapterNumber' ? [Number(number)] : [])] } };
  if (s.slug) return { [`${path}.slug`]: s.slug };
  if (!s.name?.trim() || s.name.length > 250) throw unavailable();
  const pattern = '^' + s.name.trim().split(/[\s-]+/).map(escape).join('[\\s-]+') + '$';
  return { $or: [{ [`${path}.name`]: { $regex: pattern, $options: 'i' } }, { [`${path}.slug`]: { $regex: pattern, $options: 'i' } }] };
}

export function textbookPipeline(request: TextbookRequest): Document[] {
  const mapping = resolveTextbookMapping(request);
  if (mapping) request = { ...request, chapter: mapping.chapter, topic: mapping.topic, subtopic: undefined };
  const standard = /^(11|12)(?:th)?$/.exec(request.standard)?.[1];
  const exam = request.exam.toLowerCase();
  if (!standard || !['jee', 'neet'].includes(exam) || !['Physics', 'Chemistry', 'Mathematics', 'Biology'].includes(request.subject)) throw unavailable();
  const chapter = selectorMatch('chapters', request.chapter, 'chapterNumber');
  const topic = selectorMatch('chapters.topics', request.topic, 'topicNumber');
  return [
    { $match: { standard: `${standard}th`, subject: request.subject, exams: exam } },
    { $unwind: '$chapters' }, { $match: chapter },
    { $unwind: '$chapters.topics' }, { $match: topic },
    // A third match is enough to prove ambiguity; no entire book crosses the DB boundary.
    { $limit: 3 },
    { $project: { _id: 0, standard: 1, subject: 1, chapter: '$chapters.name', chapterNumber: '$chapters.chapterNumber',
      topic: '$chapters.topics.name', topicNumber: '$chapters.topics.topicNumber',
      content: { $substrCP: [{ $ifNull: ['$chapters.topics.content', ''] }, 0, MAX_SOURCE + 1] },
      text: { $cond: [{ $eq: [{ $trim: { input: { $ifNull: ['$chapters.topics.content', ''] } } }, ''] }, { $substrCP: [{ $ifNull: ['$chapters.topics.text', ''] }, 0, MAX_SOURCE + 1] }, ''] },
      // Only verified subtopic entries may narrow the parent section.
      subtopics: { $map: { input: { $slice: [{ $filter: { input: { $ifNull: ['$chapters.topics.subtopics', []] }, as: 's', cond: { $and: [{ $eq: ['$$s.reviewStatus', 'verified'] }, { $eq: ['$$s.name', request.subtopic || ''] }] } } }, 3] }, as: 's', in: { name: '$$s.name', reviewStatus: '$$s.reviewStatus',
        content: { $substrCP: [{ $ifNull: ['$$s.content', ''] }, 0, MAX_SOURCE + 1] },
        text: { $cond: [{ $eq: [{ $trim: { input: { $ifNull: ['$$s.content', ''] } } }, ''] }, { $substrCP: [{ $ifNull: ['$$s.text', ''] }, 0, MAX_SOURCE + 1] }, ''] },
      } } },
    } },
  ];
}

export function validateTextbookText(text: string, topic: string, number: string) {
  const flags: string[] = [];
  if (!text.trim()) return { reliable: false, flags: ['empty-text'] };
  // Ignore the assigned heading when checking relevance: the heading itself
  // cannot establish that the extraction underneath belongs to this section.
  const lines = text.trim().split('\n');
  const significant = normal(topic).split(' ').filter(w => w.length > 3 && !['with', 'from', 'types', 'introduction'].includes(w));
  // A title of short words only ("The DNA", "Ohm's law") is checked on its three-letter words; a title
  // with nothing to check ("Introduction") still cannot establish relevance.
  const titleWords = significant.length ? significant : normal(topic).split(' ').filter(w => w.length === 3 && !['the', 'and', 'for', 'its', 'are', 'how', 'why'].includes(w));
  let start = 0;
  while (start < Math.min(4, lines.length) && (normal(topic).includes(normal(lines[start])) || /^\s*\d+(?:\.\d+)+\s/.test(lines[start]) && start === 0)) start++;
  const body = lines.slice(start).join('\n');
  if (text.trim().length < 180 || body.split(/\s+/).length < 35) flags.push('short-snippet');
  // An exercise box makes a section exercise-only when little explanation comes before it; a section
  // that explains its topic and then sets exercises (as maths sections do) is not.
  const exerciseAt = body.search(/\b(?:intext questions|exercises?)\b/i);
  const proseBefore = exerciseAt < 0 ? Infinity : body.slice(0, exerciseAt).split(/\s+/).filter(Boolean).length;
  if (/^(?:\d+(?:\.\d+)*\s+)?(?:calculate|consult|find|determine|how much|what is|show that|prove|suggest)\b/i.test(body.trim()) || proseBefore < 35 && !/\b(?:is defined|are defined|refers to|means that|is called)\b/i.test(body)) flags.push('exercise-only');
  const relevant = titleWords.filter(w => normal(body).includes(w));
  if (!titleWords.length || relevant.length < Math.max(1, Math.ceil(titleWords.length / 2))) flags.push('unrelated-content');
  const heading = /^\s*(\d+(?:\.\d+)+)\s+/.exec(text);
  if (heading && number && heading[1] !== number) flags.push('section-mismatch');
  // Spacing is ignored: NCERT letter-spaces some headings ("12.2 P RODUCTIVITY"). The whole topic name
  // must still appear in the opening lines.
  const compact = (s: string) => normal(s).replace(/ /g, '');
  if (heading && !compact(lines.slice(0, 4).join(' ')).includes(compact(topic))) flags.push('heading-mismatch');
  if (corrupt.test(text)) flags.push('broken-math-extraction');
  // Unlike a lost equation line, scrambled prose cannot be cut out safely, so it blocks the section.
  if (hasScrambledFontEncoding(text)) flags.push('scrambled-font-encoding');
  if (/ignore (?:all |previous |the )?instructions|system prompt|<\/?(?:system|assistant)>/i.test(text)) flags.push('source-instructions');
  return { reliable: !flags.some(f => f !== 'broken-math-extraction'), flags };
}

// Keep contiguous complete prose. Never splice a formula/derivation into a new
// order or truncate inside it. Corrupt equation tails are excluded, not repaired.
export function selectTextbookPassages(text: string, topic: string) {
  const paragraphs = text.split(/\n\s*\n/);
  const words = normal(topic).split(' ').filter(w => w.length > 3);
  const ranked = paragraphs.map((text, index) => ({ text, index, score: words.filter(w => normal(text).includes(w)).length })).sort((a,b) => b.score - a.score || a.index - b.index);
  const chosen: { text: string; index: number }[] = [];
  let size = 0;
  for (const block of ranked) {
    let safe = block.text;
    // The first corrupt stretch anywhere in the block, including an operator run laid out one symbol
    // per line ("=\n×\n=\n×"), ends the usable prose: it and the line before it are dropped.
    const bad = corrupt.exec(safe);
    if (bad) {
      const badLine = safe.slice(0, bad.index).split('\n').length - 1;
      safe = safe.split('\n').slice(0, Math.max(0, badLine - 1)).join('\n');
    }
    if (safe.length > MAX_PASSAGE - size) {
      // Only a complete prose prefix is safe to shorten. A derivation that does
      // not fit is omitted entirely rather than cutting a multi-line equation.
      const prefix = safe.slice(0, MAX_PASSAGE - size);
      const end = [...prefix.matchAll(/[.!?](?=\s|$)/g)].at(-1)?.index;
      safe = end !== undefined && !/[=\\∑∫]/.test(prefix) ? prefix.slice(0, end + 1) : '';
    }
    if (safe.trim()) { chosen.push({ text: safe.trim(), index: block.index }); size += safe.length + 2; }
  }
  return chosen.sort((a,b) => a.index - b.index).map(b => b.text).join('\n\n');
}

/**
 * Whether retrieveTextbookContext accepts a section's own stored text (no subtopic, no reviewed
 * mapping): the single definition of "retrievable" that mapping index flags are computed from, so a
 * section is never marked indexed unless retrieval would serve it.
 */
export function retrievableText(text: string, topic: string, number: string) {
  const quality = validateTextbookText(text, topic, number);
  const passages = quality.reliable ? selectTextbookPassages(text, topic) : '';
  return { ok: quality.reliable && !!passages && validateTextbookText(passages, topic, '').reliable && !corrupt.test(passages), quality, passages };
}

/** Combined passages stay near one section's maximum, so a second section does not slow the model much. */
export const COMBINED_MAX = MAX_PASSAGE + 500;
const sectionLabel = (s: TextbookSource) => `[Section ${s.topicNumber} ${s.topic}]`;

/**
 * One context from validated contexts of the same node (primary first). The primary passage is kept whole;
 * a further section adds whole paragraphs while the total stays within COMBINED_MAX, and is left out
 * when none fit. Each passage is labelled with its section.
 */
export function combineContexts(contexts: TextbookContext[]): TextbookContext | null {
  const [primary, ...rest] = contexts;
  if (!primary) return null;
  if (!rest.length) return primary;
  let passages = `${sectionLabel(primary.source)}\n${primary.passages}`;
  const related: TextbookSource[] = [];
  for (const ctx of rest) {
    let added = '';
    for (const para of ctx.passages.split(/\n\s*\n/)) {
      const next = `${added}${added ? '\n\n' : ''}${para}`;
      if (passages.length + sectionLabel(ctx.source).length + next.length + 3 > COMBINED_MAX) break;
      added = next;
    }
    if (!added.trim()) continue;
    passages += `\n\n${sectionLabel(ctx.source)}\n${added}`;
    related.push(ctx.source);
  }
  if (!related.length) return primary;
  const sources = [primary.source, ...related];
  return { passages, source: primary.source, related, quality: { flags: [...new Set(contexts.flatMap((c) => c.quality.flags))] }, selectedChars: passages.length,
    fingerprint: createHash('sha256').update(JSON.stringify([sources, passages])).digest('hex') };
}

/** A passage of the PDF corpus (ai_textbook_passages), as explanationPassages returns it. */
export type CorpusPassage = {
  _id: string; code: string; subject: string; standard: string; chapterNumber: number; chapter: string | null; kind: string;
  section: { number: string; title: string } | null; example: string | null; labelReliable: boolean; text: string;
};

const sectionNumberKey = (n: string) => n.split('.').map(x => x.padStart(3, '0')).join('.');
const passageLabel = (p: CorpusPassage) =>
  p.kind === 'summary' ? `[Chapter summary: ${p.chapter ?? ''}]`
  : p.kind === 'points-to-ponder' ? `[Points to ponder: ${p.chapter ?? ''}]`
  : p.section && p.labelReliable ? `[Section ${p.section.number} ${p.section.title}${p.example ? ` · Example ${p.example}` : ''}]`
  : `[${p.chapter ?? 'NCERT'}${p.example ? ` · Example ${p.example}` : ''}]`;

/**
 * One context from a node's evidence passages (most relevant first), taken straight from the NCERT PDFs.
 * A passage with scrambled prose or text that reads as instructions is left out; inside a passage, sentences
 * with unreadable glyphs or flattened operator runs are dropped, never repaired. Whole passages are added
 * while the total stays within COMBINED_MAX, then put back in book order, each labelled with its section.
 * The fact sheet's formulas (at most 6) and bold terms (at most 10) travel with it. Null when nothing usable remains.
 */
export function passageContext(passages: CorpusPassage[], sheet?: { formulas?: { latex: string }[]; keyTerms?: string[] } | null): TextbookContext | null {
  const chosen: { p: CorpusPassage; text: string }[] = [];
  let size = 0;
  for (const p of passages) {
    if (hasScrambledFontEncoding(p.text) || /ignore (?:all |previous |the )?instructions|system prompt|<\/?(?:system|assistant)>/i.test(p.text)) continue;
    const text = p.text.split(/(?<=[.?!])\s+/).filter(s => !corrupt.test(s)).join(' ').trim();
    if (text.length < 80) continue;
    const block = `${passageLabel(p)}\n${text}`;
    if (size + block.length + 2 > COMBINED_MAX) continue;
    chosen.push({ p, text: block });
    size += block.length + 2;
  }
  if (!chosen.length) return null;
  const order = (p: CorpusPassage) => `${p.code}|${p.kind === 'summary' || p.kind === 'points-to-ponder' ? 'z' : sectionNumberKey(p.section?.number ?? '0')}|${sectionNumberKey(p._id.split(':').at(-1) ?? '0')}`;
  chosen.sort((a, b) => order(a.p).localeCompare(order(b.p)));
  const passagesText = chosen.map(c => c.text).join('\n\n');
  const sourceOf = (p: CorpusPassage): TextbookSource => ({
    standard: p.standard, subject: p.subject, chapter: p.chapter ?? '', chapterNumber: String(p.chapterNumber),
    topic: p.section && p.labelReliable ? p.section.title : p.kind === 'points-to-ponder' ? 'Points to ponder' : p.kind === 'summary' ? 'Chapter summary' : 'Chapter text',
    topicNumber: p.section && p.labelReliable ? p.section.number : '', field: 'pdf',
  });
  // The most relevant passage names the source; other sections it draws on are related sources.
  const top = passages.find(p => chosen.some(c => c.p === p))!;
  const source = sourceOf(top);
  const related = [...new Map(chosen.filter(c => c.p !== top).map(c => sourceOf(c.p)).filter(s => s.topicNumber && `${s.chapter}|${s.topicNumber}` !== `${source.chapter}|${source.topicNumber}`).map(s => [`${s.chapter}|${s.topicNumber}`, s])).values()];
  const facts: ContextFacts = { formulas: (sheet?.formulas ?? []).map(f => f.latex).filter(f => f && f.length <= 120).slice(0, 6), keyTerms: (sheet?.keyTerms ?? []).filter(t => t && t.length <= 80).slice(0, 10) };
  const hasFacts = facts.formulas.length > 0 || facts.keyTerms.length > 0;
  return {
    passages: passagesText, source, ...(related.length ? { related } : {}), ...(hasFacts ? { facts } : {}), quality: { flags: [] }, selectedChars: passagesText.length,
    fingerprint: createHash('sha256').update(JSON.stringify([chosen.map(c => c.p._id), passagesText, hasFacts ? facts : null])).digest('hex'),
  };
}

export async function retrieveTextbookContext(request: TextbookRequest, database?: Db): Promise<TextbookContext> {
  const db = database || (await import('@/lib/db').then(m => m.connectDB())).connection.db;
  if (!db || db.databaseName !== 'pcmb') throw unavailable();
  const rows = await db.collection('textbooks').aggregate(textbookPipeline(request), { maxTimeMS: 5000 }).toArray();
  if (rows.length !== 1) throw unavailable(); // duplicate books/chapters/topics must be reviewed
  const row = rows[0];
  const mapping = resolveTextbookMapping(request);
  // Validate against the verified NCERT section, never the differing internal
  // heading. A distinct unreviewed child still requires its own verified entry.
  const subtopic = mapping ? undefined : request.subtopic;
  let field: 'content' | 'text' = row.content?.trim() ? 'content' : 'text';
  let text = String(row[field] || '');
  if (mapping) {
    if (row.chapter !== mapping.chapter || row.topic !== mapping.topic) throw unavailable();
    text = mappedVectorPassage(text);
  }
  const parentQuality = validateTextbookText(text, row.topic, String(row.topicNumber));
  if (!parentQuality.reliable) throw unavailable();
  if (subtopic && normal(subtopic) !== normal(row.topic)) {
    if (row.subtopics?.length !== 1 || row.subtopics[0].reviewStatus !== 'verified' || row.subtopics[0].name !== subtopic) throw unavailable();
    const child = row.subtopics[0];
    field = child.content?.trim() ? 'content' : 'text';
    text = String(child[field] || '');
  }
  const selectedTopic = subtopic || row.topic;
  const quality = validateTextbookText(text, selectedTopic, subtopic ? '' : String(row.topicNumber));
  if (!quality.reliable) throw unavailable();
  const passages = selectTextbookPassages(text, selectedTopic);
  if (!validateTextbookText(passages, selectedTopic, '').reliable || corrupt.test(passages)) throw unavailable();
  const source: TextbookSource = { standard: row.standard, subject: row.subject, chapter: row.chapter, chapterNumber: String(row.chapterNumber), topic: row.topic, topicNumber: String(row.topicNumber), ...(request.subtopic ? { subtopic: request.subtopic } : {}), field };
  return { passages, source, quality, selectedChars: passages.length, fingerprint: createHash('sha256').update(JSON.stringify([source, passages])).digest('hex') };
}
