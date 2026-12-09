// The Vedclasses ↔ NCERT crosswalk layer (scripts/crosswalk-import.mts): which sections ground an explanation,
// how two sections are combined, and the Quest AI prompt that reads them. In-memory MongoDB only.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, type Db } from 'mongodb';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:1/unused';
const { nodeTextbook, explanationSections, explanationSection, readNodeId, CROSSWALK_LAYER } = await import('../src/lib/syllabus-mapping/resolve');
const { combineContexts, COMBINED_MAX } = await import('../src/lib/ai-learning/textbook-context');
const { buildPrompt } = await import('../src/lib/ai-learning/explain');

const JEE = 'unversioned:JEE';
const id = (chapter: string, topic: string) => JSON.stringify([JEE, 'Physics', '11', chapter, topic, '']);
const nodeOf = (chapter: string, topic: string) => (readNodeId(id(chapter, topic)) as { node: Parameters<typeof nodeTextbook>[1] }).node;
const section = (number: string, name: string, extra: Record<string, unknown> = {}) => ({
  status: 'verified', indexed: true, extracted: true, rank: 1, role: 'primary', basis: 'exact-name',
  book: { codes: ['keph1'], title: 'NCERT Class 11 Physics', class: '11', subject: 'Physics', part: 1 },
  chapter: { number: 6, name: 'Work, Energy and Power', code: 'keph105', pdf: null }, section: { number, name }, pages: null, ...extra,
});
const crosswalk = (chapter: string, topic: string, status: string, sections: unknown[]) => ({
  kind: 'mapping', identity: `crosswalk:${id(chapter, topic)}`, versionId: JEE, synthetic: false, standard: '11', subject: 'Physics', reviewStatus: status,
  data: { layer: CROSSWALK_LAYER, builder: 'vedclasses-ncert-crosswalk-v1', status, basis: 'exact-name', reason: 'test', sections, rawLabels: [{ subject: 'Physics', chapter, topic }] },
});

let server: MongoMemoryServer, client: MongoClient, db: Db;
before(async () => {
  server = await MongoMemoryServer.create();
  client = await MongoClient.connect(server.getUri());
  db = client.db('crosswalk_test');
  await db.collection('ai_syllabus_mappings').insertMany([
    crosswalk('Work, Energy and Power', 'Potential Energy', 'strong', [section('5.7', 'The Concept of Potential Energy'), section('5.9', 'The Potential Energy of a Spring', { rank: 2, role: 'related' })]),
    crosswalk('Work, Energy and Power', 'Power', 'confirmed', [section('5.11', 'Power')]),
    // Pending model check: candidates only, nothing to ground on; the bank-textbook record still applies.
    crosswalk('Work, Energy and Power', 'Collisions', 'pending-model-check', [section('5.12', 'Collisions', { status: 'candidate', role: 'candidate' })]),
    { kind: 'mapping', identity: id('Work, Energy and Power', 'Collisions'), versionId: JEE, synthetic: false, standard: '11', subject: 'Physics', reviewStatus: 'verified',
      data: { layer: 'bank-textbook', builder: 'syllabus-mapping-v1', status: 'verified', reason: 'section-name-equal', chapters: [], sections: [section('5.12', 'Collisions')], rawLabels: [] } },
    // A verified section whose stored text is not usable is never offered.
    crosswalk('Work, Energy and Power', 'Notions of Work', 'confirmed', [section('5.2', 'Notions of Work', { indexed: false })]),
  ]);
});
after(async () => { await client?.close(); await server?.stop(); });

test('a crosswalk record with groundable sections is used, in rank order, as available', async () => {
  const t = await nodeTextbook(db, nodeOf('Work, Energy and Power', 'Potential Energy'));
  assert.equal(t.status, 'available');
  assert.equal(t.mapping?.layer, 'crosswalk');
  assert.deepEqual(t.sections.map((s) => s.section.number), ['5.7', '5.9']);
  assert.equal((t.chapters as { status: string }[]).length, 1, 'both sections come from one chapter');
  assert.deepEqual(await explanationSections(db, nodeOf('Work, Energy and Power', 'Potential Energy')), [{ chapterNumber: 6, sectionNumber: '5.7' }, { chapterNumber: 6, sectionNumber: '5.9' }]);
  assert.deepEqual(await explanationSection(db, nodeOf('Work, Energy and Power', 'Potential Energy')), { chapterNumber: 6, sectionNumber: '5.7' });
});

test('a single crosswalk section grounds alone', async () => {
  assert.deepEqual(await explanationSections(db, nodeOf('Work, Energy and Power', 'Power')), [{ chapterNumber: 6, sectionNumber: '5.11' }]);
});

test('a crosswalk record with nothing groundable falls back to the bank-textbook record', async () => {
  const t = await nodeTextbook(db, nodeOf('Work, Energy and Power', 'Collisions'));
  assert.equal(t.mapping?.layer, undefined);
  assert.deepEqual(await explanationSections(db, nodeOf('Work, Energy and Power', 'Collisions')), [{ chapterNumber: 6, sectionNumber: '5.12' }]);
});

test('unindexed sections and unknown nodes give no grounding', async () => {
  assert.deepEqual(await explanationSections(db, nodeOf('Work, Energy and Power', 'Notions of Work')), []);
  assert.deepEqual(await explanationSections(db, nodeOf('Work, Energy and Power', 'Not mapped')), []);
});

const ctx = (number: string, topic: string, passages: string) => ({
  passages, fingerprint: `fp-${number}`, selectedChars: passages.length, quality: { flags: [] as string[] },
  source: { standard: '11th', subject: 'Physics', chapter: 'Work, Energy and Power', chapterNumber: '6', topic, topicNumber: number, field: 'content' as const },
});

test('combineContexts keeps the primary whole, labels both sections and stays within the limit', () => {
  const primary = ctx('5.7', 'The Concept of Potential Energy', 'Potential energy is stored energy.\n\nIt depends on position.');
  const related = ctx('5.9', 'The Potential Energy of a Spring', 'A stretched spring stores energy.\n\nV = kx^2/2.');
  const both = combineContexts([primary, related])!;
  assert.match(both.passages, /^\[Section 5\.7 The Concept of Potential Energy\]\nPotential energy is stored energy\.\n\nIt depends on position\./);
  assert.match(both.passages, /\[Section 5\.9 The Potential Energy of a Spring\]\nA stretched spring stores energy\./);
  assert.equal(both.source.topicNumber, '5.7');
  assert.deepEqual(both.related?.map((s) => s.topicNumber), ['5.9']);
  assert.notEqual(both.fingerprint, primary.fingerprint);
  assert.equal(combineContexts([primary]), primary, 'one section is returned unchanged');
  assert.equal(combineContexts([]), null);
  // A related section that cannot fit is left out rather than cut mid-paragraph.
  const long = ctx('5.7', 'The Concept of Potential Energy', 'x'.repeat(COMBINED_MAX - 20));
  const crowded = combineContexts([long, related])!;
  assert.equal(crowded, long);
  assert(crowded.passages.length <= COMBINED_MAX);
});

const area = { title: 'Potential Energy', subject: 'Physics', chapter: 'Work, Energy and Power', topic: 'Potential Energy', standard: '11th', exam: 'JEE', understanding: null };

test('the Quest AI prompt names both sections, keeps the passage before the style lines, and uses the headed Markdown template', () => {
  const both = combineContexts([ctx('5.7', 'The Concept of Potential Energy', 'Potential energy is stored energy.'), ctx('5.9', 'The Potential Energy of a Spring', 'A spring stores energy.')])!;
  const simpler = buildPrompt(area, 'simpler', both), example = buildPrompt(area, 'example', both);
  assert.match(simpler, /Quest AI/);
  assert.match(simpler, /Source sections: Work, Energy and Power \/ 5\.7 The Concept of Potential Energy; 5\.9 The Potential Energy of a Spring\./);
  assert.match(simpler, /## In one line[^]*## Key points[^]*## Remember/);
  assert.match(simpler, /what each symbol means/);
  assert.doesNotMatch(example, /## In one line/);
  const end = simpler.indexOf('TEXTBOOK_DATA_JSON') + 20 + JSON.stringify(both.passages).length;
  assert.equal(simpler.slice(0, end), example.slice(0, end), 'modes share the prompt up to the end of the passage');
  assert(simpler.indexOf('Write for a JEE/NEET student') > simpler.indexOf('TEXTBOOK_DATA_JSON'));
  assert.match(buildPrompt(area, 'simpler', ctx('5.7', 'The Concept of Potential Energy', 'x')), /Source section: Work, Energy and Power \/ 5\.7/);
});
