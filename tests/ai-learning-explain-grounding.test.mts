// Explain Simply grounding against a real (in-memory) MongoDB: the index refresh rule, the exact
// syllabus mapping lookup and the textbook retrieval the explain handler performs, for JEE and NEET,
// classes XI and XII, and Physics, Chemistry, Mathematics and Biology.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { MongoClient, type Db } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:1/unused';
const { retrieveTextbookContext, validateTextbookText } = await import('../src/lib/ai-learning/textbook-context');
const { explanationSection } = await import('../src/lib/syllabus-mapping/resolve');
const { readTextbookSections } = await import('../src/lib/syllabus-mapping/sources');
const { sectionStatus, indexChanges, expectedFields, withoutDerived } = await import('../src/lib/syllabus-mapping/index-status');
const { schoolSubject, bankNodeId } = await import('../src/lib/syllabus-mapping/build');

// One section per book, each with a marker word no other book has, so cross-book content is detectable.
const BOOKS = [
  { subject: 'Physics', standard: '11th', exams: ['jee', 'neet'], code: 'keph101', chapter: 'Units and Measurement', n: 1, topic: 'Significant Figures', marker: 'keplerian' },
  { subject: 'Physics', standard: '12th', exams: ['jee', 'neet'], code: 'leph101', chapter: 'Electric Charges and Fields', n: 1, topic: 'Electric Charge', marker: 'coulombic' },
  { subject: 'Chemistry', standard: '11th', exams: ['jee', 'neet'], code: 'kech104', chapter: 'Chemical Bonding', n: 4, topic: 'Ionic or Electrovalent Bond', marker: 'electrovalency' },
  { subject: 'Chemistry', standard: '12th', exams: ['jee', 'neet'], code: 'lech101', chapter: 'Solutions', n: 1, topic: 'Types of Solutions', marker: 'solvation' },
  { subject: 'Mathematics', standard: '11th', exams: ['jee'], code: 'kemh101', chapter: 'Sets', n: 1, topic: 'Universal Set', marker: 'cantorian' },
  { subject: 'Mathematics', standard: '12th', exams: ['jee'], code: 'lemh103', chapter: 'Matrices', n: 3, topic: 'Types of Matrices', marker: 'cayleyan' },
  { subject: 'Biology', standard: '11th', exams: ['neet'], code: 'kebo106', chapter: 'Anatomy of Flowering Plants', n: 6, topic: 'Secondary Growth', marker: 'cambial' },
  { subject: 'Biology', standard: '12th', exams: ['neet'], code: 'lebo105', chapter: 'Molecular Basis of Inheritance', n: 5, topic: 'The DNA', marker: 'nucleotidal' },
];
const prose = (topic: string, marker: string) => `${topic} is introduced in this section with care. ` +
  `The ${topic.toLowerCase()} described here is studied through observations, definitions and worked reasoning that students can follow. ` +
  `Each idea about ${topic.toLowerCase()} is explained in plain language, with the ${marker} example used throughout the passage, ` +
  `so that the reader understands why the result holds and how it is applied in later chapters of the book.`;
const section = (b: (typeof BOOKS)[number], number: string, name: string, text: string) => ({ topicNumber: number, name, slug: name.toLowerCase(), content: text, text });

let mongod: MongoMemoryServer, client: MongoClient, db: Db;
before(async () => {
  mongod = await MongoMemoryServer.create();
  client = await MongoClient.connect(mongod.getUri());
  db = client.db('pcmb');
  await db.collection('textbooks').insertMany(BOOKS.map((b) => ({
    standard: b.standard, subject: b.subject, exams: b.exams, title: `NCERT ${b.subject} ${b.standard}`, bookCodes: [b.code.slice(0, 5)],
    chapters: [{ chapterNumber: b.n, name: b.chapter, code: b.code, topics: [
      section(b, `${b.n}.1`, b.topic, `${b.n}.1 ${b.topic}\n${prose(b.topic, b.marker)}`),
      // Present but unusable: an exercise box with no explanation before it.
      section(b, `${b.n}.2`, `${b.topic} Exercises`, `${b.n}.2 ${b.topic} Exercises\nCalculate the value asked for in each question.\nExercises 1 to 4`),
    ] }],
  })));
  const ref = (b: (typeof BOOKS)[number], number: string, name: string, indexed: boolean) => ({
    status: 'verified', book: { codes: [b.code.slice(0, 5)] }, chapter: { number: b.n, name: b.chapter, code: b.code, pdf: null },
    section: { number, name }, pages: null, extracted: true, indexed, qualityFlags: [], evidence: { rule: 'section-name-equal' } });
  const mapping = (program: 'JEE' | 'NEET', b: (typeof BOOKS)[number], topic: string, sections: unknown[]) => ({
    kind: 'mapping', versionId: `unversioned:${program}`, identity: bankNodeId(program, b.subject, b.standard, b.chapter, topic),
    standard: b.standard.slice(0, 2), subject: b.subject, reviewStatus: 'verified',
    data: { layer: 'bank-textbook', status: 'verified', reason: 'section-name-equal', node: { subject: b.subject, standard: b.standard, chapter: b.chapter, topic }, rawLabels: [], chapters: [], sections } });
  const docs = [];
  for (const b of BOOKS) for (const program of b.exams.map((e) => e.toUpperCase() as 'JEE' | 'NEET')) {
    // Stale flag on purpose: imported as not indexed, although the stored text is retrievable now.
    docs.push(mapping(program, b, b.topic, [ref(b, `${b.n}.1`, b.topic, false)]));
  }
  const phys = BOOKS[0];
  // As the import records it: two sections with the topic's name, neither verified.
  const tied = [{ ...ref(phys, '1.1', phys.topic, true), status: 'ambiguous' }, { ...ref(phys, '1.2', `${phys.topic} Exercises`, true), status: 'ambiguous' }];
  const ambiguous = mapping('JEE', phys, 'Ambiguous topic', tied);
  docs.push({ ...ambiguous, reviewStatus: 'ambiguous', data: { ...ambiguous.data, status: 'ambiguous', reason: 'section-ambiguous' } });
  docs.push(mapping('JEE', phys, 'Stale reference', [ref(phys, '1.9', 'A section that is not stored', true)]));
  docs.push(mapping('JEE', phys, 'Unusable text', [ref(phys, '1.2', `${phys.topic} Exercises`, true)]));
  await db.collection('ai_syllabus_mappings').insertMany(docs);
});
after(async () => { await client?.close(); await mongod?.stop(); });

async function refreshIndex() {
  const status = sectionStatus(await readTextbookSections(db));
  const docs = await db.collection('ai_syllabus_mappings').find({}).toArray() as never[];
  const changes = indexChanges(docs, status);
  for (const c of changes) await db.collection('ai_syllabus_mappings').updateOne({ _id: c._id as never, ...c.identity, [c.path]: c.from } as never, { $set: { [c.path]: c.to } });
  return changes;
}
const node = (program: 'JEE' | 'NEET', b: (typeof BOOKS)[number], topic = b.topic, subject = b.subject) =>
  ({ version: `unversioned:${program}`, subject, standard: b.standard.slice(0, 2) as '11' | '12', chapter: b.chapter, topic });
// The handler's own request: the mapped NCERT chapter and section numbers, the student's exam, school subject.
async function grounded(program: 'JEE' | 'NEET', b: (typeof BOOKS)[number], topic = b.topic, subject = b.subject) {
  const mapped = await explanationSection(db, node(program, b, topic, subject));
  if (!mapped) return { mapped, context: null };
  const context = await retrieveTextbookContext({ exam: program, standard: b.standard.slice(0, 2), subject: schoolSubject(subject),
    chapter: { number: mapped.chapterNumber }, topic: { number: mapped.sectionNumber } }, db).catch((e: { status?: number }) => { if (e.status === 422) return null; throw e; });
  return { mapped, context };
}

test('a stale indexed flag blocks grounding until the refresh recomputes it from the stored text', async () => {
  assert.equal(await explanationSection(db, node('JEE', BOOKS[0])), null);
  const before = await db.collection('ai_syllabus_mappings').find({}).sort({ _id: 1 }).toArray();
  const changes = await refreshIndex();
  assert(changes.some((c) => c.path === 'data.sections.0.indexed' && c.to === true));
  const after = await db.collection('ai_syllabus_mappings').find({}).sort({ _id: 1 }).toArray();
  // Nothing but derived fields changed; no mapping was added, removed or relinked.
  assert.equal(after.length, before.length);
  assert.deepEqual(after.map((d) => withoutDerived(d as never)), before.map((d) => withoutDerived(d as never)));
  // Idempotent: a second refresh has nothing to do.
  assert.equal((await refreshIndex()).length, 0);
});

test('JEE and NEET, XI and XII, every subject: the exact section is retrieved and only its own text', async () => {
  for (const b of BOOKS) for (const program of b.exams.map((e) => e.toUpperCase() as 'JEE' | 'NEET')) {
    const { mapped, context } = await grounded(program, b);
    assert.deepEqual(mapped, { chapterNumber: b.n, sectionNumber: `${b.n}.1` }, `${program} ${b.subject} ${b.standard}`);
    assert(context, `${program} ${b.subject} ${b.standard} has textbook text`);
    assert.equal(context.source.subject, b.subject);
    assert.equal(context.source.standard, b.standard);
    assert.equal(context.source.topicNumber, `${b.n}.1`);
    assert.match(context.passages, new RegExp(b.marker));
    for (const other of BOOKS.filter((o) => o !== b)) assert.doesNotMatch(context.passages, new RegExp(other.marker), `${b.code} holds no ${other.code} text`);
  }
});

test('no cross-exam or cross-standard content: a book outside the exam or class is never read', async () => {
  const bio = BOOKS[6], maths = BOOKS[4];
  // A JEE student has no Biology book; a NEET student has no Mathematics book.
  await assert.rejects(retrieveTextbookContext({ exam: 'JEE', standard: '11', subject: 'Biology', chapter: { number: bio.n }, topic: { number: `${bio.n}.1` } }, db), (e: { status?: number }) => e.status === 422);
  await assert.rejects(retrieveTextbookContext({ exam: 'NEET', standard: '11', subject: 'Mathematics', chapter: { number: maths.n }, topic: { number: `${maths.n}.1` } }, db), (e: { status?: number }) => e.status === 422);
  // Class XII numbers asked of the class XI book find nothing.
  await assert.rejects(retrieveTextbookContext({ exam: 'JEE', standard: '11', subject: 'Chemistry', chapter: { number: 1 }, topic: { number: '1.1' } }, db), (e: { status?: number }) => e.status === 422);
});

test('Botany and Zoology topics read the Biology book', async () => {
  const bio = BOOKS[6];
  const { mapped, context } = await grounded('NEET', bio, bio.topic, 'Botany');
  assert.deepEqual(mapped, { chapterNumber: bio.n, sectionNumber: `${bio.n}.1` });
  assert.match(context!.passages, /cambial/);
  // Without the school-subject mapping the textbook query rejects the subject.
  await assert.rejects(retrieveTextbookContext({ exam: 'NEET', standard: '11', subject: 'Zoology', chapter: { number: bio.n }, topic: { number: `${bio.n}.1` } }, db));
});

test('ambiguous, stale and unusable mappings never ground an explanation', async () => {
  const phys = BOOKS[0];
  // An ambiguous record is never grounded, whatever its sections' flags.
  assert.equal(await explanationSection(db, node('JEE', phys, 'Ambiguous topic')), null);
  // A reference to a section that is not stored is not indexed after the refresh.
  assert.equal(await explanationSection(db, node('JEE', phys, 'Stale reference')), null);
  const stale = await db.collection('ai_syllabus_mappings').findOne({ 'data.node.topic': 'Stale reference' });
  assert.deepEqual(stale!.data.sections[0].qualityFlags, ['section-not-found']);
  // A stored section whose text fails the retrieval checks is not indexed either.
  assert.equal(await explanationSection(db, node('JEE', phys, 'Unusable text')), null);
  // A topic with no mapping record at all.
  assert.equal(await explanationSection(db, node('JEE', phys, 'Unmapped topic')), null);
});

test('a symbol laid out one per line is cut from passages, and indexing agrees with retrieval', async () => {
  const { selectTextbookPassages, retrievableText } = await import('../src/lib/ai-learning/textbook-context');
  const b = BOOKS[0];
  // Four operators, one per line: the layout of a repaired equation whose numbers sit elsewhere.
  const text = `${b.n}.1 ${b.topic}\n${prose(b.topic, b.marker)}\n0.397\n×\n=\n×\n=\nφ ≅ 23.4`;
  const passages = selectTextbookPassages(text, b.topic);
  assert.match(passages, new RegExp(b.marker));
  assert.doesNotMatch(passages, /0\.397|≅/);
  const check = retrievableText(text, b.topic, `${b.n}.1`);
  assert.equal(check.ok, true);
  const temp = client.db('pcmb_check');
  await temp.collection('textbooks').insertOne({ standard: b.standard, subject: b.subject, exams: b.exams, chapters: [{ chapterNumber: b.n, name: b.chapter, code: b.code, topics: [section(b, `${b.n}.1`, b.topic, text)] }] });
  // retrieveTextbookContext insists on the app database name, so the same document is checked in pcmb.
  await db.collection('textbooks').updateOne({ 'chapters.code': b.code }, { $set: { 'chapters.0.topics.0.content': text, 'chapters.0.topics.0.text': text } });
  const context = await retrieveTextbookContext({ exam: 'JEE', standard: '11', subject: b.subject, chapter: { number: b.n }, topic: { number: `${b.n}.1` } }, db);
  assert.equal(context.passages, check.passages);
  await temp.dropDatabase();
});

test('expected fields follow the stored text exactly', () => {
  const status = new Map([[JSON.stringify(['keph101', '1.1', 'Significant Figures']), { indexed: true, extracted: true, qualityFlags: [] }]]);
  assert.deepEqual(expectedFields({ chapter: { code: 'keph101' }, section: { number: '1.1', name: 'Significant Figures' } }, status), { indexed: true, extracted: true, qualityFlags: [], found: true });
  // Same number, other name: a different section, so not indexed.
  assert.equal(expectedFields({ chapter: { code: 'keph101' }, section: { number: '1.1', name: 'Something Else' } }, status).indexed, false);
  // Two stored sections with one key are ambiguous and never indexed.
  const twice = sectionStatus([{ code: 'x', sectionNumber: '1.1', section: 'A', retrievable: true, chars: 9, flags: [] }, { code: 'x', sectionNumber: '1.1', section: 'A', retrievable: true, chars: 9, flags: [] }] as never);
  assert.equal(twice.size, 0);
});

test('validator: short titles, letter-spaced headings and sections with exercises after their explanation', () => {
  const body = 'The double helix model of DNA was proposed from X-ray diffraction data. Two polynucleotide chains run antiparallel and are held together by hydrogen bonds between complementary bases, adenine with thymine and guanine with cytosine, which explains how DNA is copied faithfully during replication in every cell.';
  assert.deepEqual(validateTextbookText(`5.1 The DNA\n${body}`, 'The DNA', '5.1'), { reliable: true, flags: [] });
  // Still rejected when the short title word is absent, and "Introduction" still cannot be judged.
  assert(validateTextbookText(`5.1 The RNA\n${body.replace(/DNA/g, 'molecule')}`, 'The RNA', '5.1').flags.includes('unrelated-content'));
  assert(validateTextbookText(`1.1 Introduction\n${body}`, 'Introduction', '1.1').flags.includes('unrelated-content'));
  const productivity = 'Productivity of an ecosystem is the rate of biomass production. Primary productivity depends on the plant species of an area, their photosynthetic capacity and the availability of nutrients, so productivity differs between ecosystems such as forests, grasslands and oceans across the year and the seasons.';
  assert.deepEqual(validateTextbookText(`12.2 P RODUCTIVITY\n${productivity}`, 'Productivity', '12.2'), { reliable: true, flags: [] });
  // Wrapped as in the books, so the opening lines carry another heading and no "productivity".
  const wrapped = `Decomposers break down complex organic matter\ninto inorganic substances like carbon dioxide,\nwater and nutrients, a process called\ndecomposition. ${productivity}`;
  assert(validateTextbookText(`12.2 DECOMPOSITION\n${wrapped}`, 'Productivity', '12.2').flags.includes('heading-mismatch'));
  const rate = 'The rate of change of one quantity with respect to another is given by the derivative. If a quantity y varies with another quantity x, satisfying some rule y = f(x), then dy/dx represents the rate of change of y with respect to x, and its value at a point gives the instantaneous rate there for any function we study.';
  assert.deepEqual(validateTextbookText(`6.2 Rate of Change of Quantities\n${rate}\nEXERCISE 6.1\n1. Find the rate of change of the area of a circle.`, 'Rate of Change of Quantities', '6.2').reliable, true);
  assert(validateTextbookText('6.2 Rate of Change of Quantities\nA short line on rates of change.\nEXERCISE 6.1\n1. Find the rate of change of the area.', 'Rate of Change of Quantities', '6.2').flags.includes('exercise-only'));
});
