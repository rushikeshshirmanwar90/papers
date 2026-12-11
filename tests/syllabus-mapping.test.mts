/* eslint-disable @typescript-eslint/no-explicit-any */
// Milestone 3B: official syllabus ↔ NCERT ↔ question bank mappings.
// Pure builder rules, the idempotent import, and the learning-page answer
// against a throwaway in-memory MongoDB. Run: npx tsx --test tests/syllabus-mapping.test.mts
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Db } from 'mongodb';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:1/unused';
const { buildMappings, bankNodeId } = await import('../src/lib/syllabus-mapping/build');
const { applyImport, planImport, assertTestTarget } = await import('../src/lib/syllabus-mapping/import');
const { readNodeId, resolveOfficialUnit, explanationSection, nodeTextbook } = await import('../src/lib/syllabus-mapping/resolve');
const { learningUnit } = await import('../src/lib/syllabus-mapping/learning');
const { squash, chapterLabel, containsPhrase } = await import('../src/lib/syllabus-mapping/match');
const { reviewedSectionLinks } = await import('../src/lib/ai-learning/textbook-mappings');
import type { Inputs, TextbookSection, BankCell } from '../src/lib/syllabus-mapping/build';

// ─── fixtures ──────────────────────────────────────────────────────────────

const JEE = 'jee-main-2027@sha256:aaa', NEET = 'neet-ug-2026@sha256:bbb';
const unit = (id: string, subject: string, number: number, title: string, text: string) => ({ id, subject, number, title, text, pageStart: 1, pageEnd: 1 });
const versions: Inputs['versions'] = [
  { versionId: JEE, program: 'JEE', exam: 'JEE Main', year: 2027, sourceSha256: 'aaa', units: [
    unit('jee:physics:u02', 'Physics', 2, 'Kinematics', 'Frame of reference, motion in a straight line, relative velocity. Motion in a plane, projectile motion, uniform circular motion.'),
    unit('jee:physics:u11', 'Physics', 11, 'Current Electricity', 'Electric current, drift velocity.'),
    unit('jee:physics:u18', 'Physics', 18, 'Atoms and Nuclei', 'Alpha-particle scattering experiment.'),
    unit('jee:chemistry:u05', 'Chemistry', 5, 'SOLUTIONS', 'Ideal and non-ideal solutions; Raoult\'s law.'),
    unit('jee:chemistry:u06', 'Chemistry', 6, 'EQUILIBRIUM', 'Equilibrium in solutions; ideal and non-ideal solutions.'),
    unit('jee:chemistry:u11', 'Chemistry', 11, 'd -and f- BLOCK ELEMENTS', 'Transition elements: physical properties and trends.'),
    unit('jee:mathematics:u12', 'Mathematics', 12, 'VECTOR ALGEBRA', 'Vectors and scalars, addition of vectors.'),
  ] },
  { versionId: NEET, program: 'NEET', exam: 'NEET (UG)', year: 2026, sourceSha256: 'bbb', units: [
    unit('neet:physics:u02', 'Physics', 2, 'KINEMATICS', 'Scalars and vectors, projectile motion, motion in a plane.'),
    unit('neet:biology:u05', 'Biology', 5, 'Human Physiology', 'Breathing and Respiration: Respiratory organs in animals; Mechanism of breathing.'),
  ] },
];
const section = (p: Partial<TextbookSection> & Pick<TextbookSection, 'code' | 'chapter' | 'chapterNumber' | 'sectionNumber' | 'section' | 'subject' | 'standard' | 'exams'>): TextbookSection =>
  ({ bookId: `book-${p.subject}-${p.standard}`, bookCodes: [p.code.slice(0, 5)], bookTitle: `NCERT ${p.subject}`, part: 1, pdfPath: `x/${p.code}.pdf`, chars: 2000, retrievable: true, flags: [], ...p });
const phy11 = { subject: 'Physics', standard: '11th' as const, exams: ['jee', 'neet'] };
const sections: TextbookSection[] = [
  section({ ...phy11, code: 'keph103', chapter: 'Motion in a Plane', chapterNumber: 3, sectionNumber: '3.1', section: 'Introduction' }),
  section({ ...phy11, code: 'keph103', chapter: 'Motion in a Plane', chapterNumber: 3, sectionNumber: '3.2', section: 'Scalars and Vectors' }),
  section({ ...phy11, code: 'keph103', chapter: 'Motion in a Plane', chapterNumber: 3, sectionNumber: '3.9', section: 'Projectile Motion' }),
  section({ ...phy11, code: 'keph103', chapter: 'Motion in a Plane', chapterNumber: 3, sectionNumber: '3.10', section: 'Uniform Circular Motion', retrievable: false, flags: ['broken-math-extraction', 'unrelated-content'] }),
  section({ ...phy11, code: 'keph102', chapter: 'Motion in a Straight Line', chapterNumber: 2, sectionNumber: '2.5', section: 'Relative Velocity' }),
  section({ subject: 'Physics', standard: '12th', exams: ['jee', 'neet'], code: 'leph103', chapter: 'Current Electricity', chapterNumber: 3, sectionNumber: '3.2', section: 'Electric Current' }),
  section({ subject: 'Physics', standard: '12th', exams: ['jee', 'neet'], code: 'leph206', chapter: 'Semiconductor Electronics: Materials, Devices and Simple Circuits', chapterNumber: 14, sectionNumber: '14.5', section: 'p-n Junction' }),
  section({ subject: 'Chemistry', standard: '12th', exams: ['jee', 'neet'], code: 'lech101', chapter: 'Solutions', chapterNumber: 1, sectionNumber: '1.5', section: 'Ideal and Non-ideal Solutions' }),
  section({ subject: 'Chemistry', standard: '12th', exams: ['jee', 'neet'], code: 'lech201', chapter: 'Haloalkanes and Haloarenes', chapterNumber: 6, sectionNumber: '6.6', section: 'Physical Properties' }),
  section({ subject: 'Mathematics', standard: '12th', exams: ['jee'], code: 'lemh204', chapter: 'Vector Algebra', chapterNumber: 10, sectionNumber: '10.4', section: 'Addition of Vectors' }),
  section({ subject: 'Biology', standard: '11th', exams: ['neet'], code: 'kebo114', chapter: 'Breathing and Exchange of Gases', chapterNumber: 14, sectionNumber: '14.1', section: 'Respiratory Organs' }),
  section({ subject: 'Biology', standard: '11th', exams: ['neet'], code: 'kebo114', chapter: 'Breathing and Exchange of Gases', chapterNumber: 14, sectionNumber: '14.2', section: 'Mechanism of Breathing' }),
];
const pages: Inputs['pages'] = { keph103: { sha256: 'pdfsha', pages: 22, unreadablePages: [], headings: [
  { number: '3.2', text: 'SCALARS AND VECTORS', page: 1 }, { number: '3.9', text: 'PROJECTILE MOTION', page: 12 }, { number: '3.10', text: 'UNIFORM CIRCULAR MOTION', page: 14 },
] } };
const cell = (subject: string, standard: '11th' | '12th', chapter: string, topic: string): BankCell => ({ subject, standard, chapter, topic });
const bank: BankCell[] = [
  cell('Physics', '11th', '2 Motion in a Plane', 'Projectile Motion'),
  cell('Physics', '11th', '1 Motion in a Plane: Vectors', 'Fundamentals of Vectors'),
  cell('Physics', '11th', 'Motion in a Plane', 'Uniform Circular Motion'),
  cell('Physics', '11th', 'Motion in a Straight Line', 'Average Velocity and Average Speed'),
  cell('Physics', '11th', 'Current Electricity', "Ohm's Law"),
  cell('Physics', '12th', 'Current Electricity', 'Electric Current'),
  cell('Physics', '12th', 'Semiconductor Electronics', 'p-n Junction'),
  cell('Biology', '11th', 'Breathing and Exchange of Gases', 'Respiratory Organs'),
  cell('Zoology', '11th', 'Breathing and Exchange of Gases', 'Mechanism of Breathing'),
  cell('Mathematics', '12th', 'Vector Algebra', 'Addition of Vectors'),
  cell('Chemistry', '12th', 'Solutions', 'Ideal and  Non-ideal Solutions'),
  cell('Chemistry', '12th', 'Solutions ', 'Types'),
  cell('Chemistry', '12th', 'Solutions', 'Types'),
  cell('Chemistry', '11th', 'States of Matter', ''),
];
const inputs: Inputs = { versions, sections, pages, bank, reviewed: reviewedSectionLinks, programSubjects: { JEE: ['Physics', 'Chemistry', 'Mathematics'], NEET: ['Physics', 'Chemistry', 'Biology'] } };
const built = buildMappings(inputs);
const find = (layer: string, versionId: string, pred: (d: Record<string, any>) => boolean) => built.records.filter((r) => r.data.layer === layer && r.versionId === versionId && pred(r.data as Record<string, any>));
const unitLink = (versionId: string, unitId: string, code: string, number: string) => find('unit-textbook', versionId, (d) => d.unitId === unitId && d.chapter.code === code && d.section.number === number)[0];
const bankRecord = (program: 'JEE' | 'NEET', subject: string, standard: '11th' | '12th', chapter: string, topic: string) => built.records.find((r) => r.data.layer === 'bank-textbook' && r.identity === bankNodeId(program, subject, standard, chapter, topic));

// ─── text evidence ─────────────────────────────────────────────────────────

describe('text evidence', () => {
  test('phrases match whole words in order; plurals and punctuation do not matter; nothing fuzzy', () => {
    assert(containsPhrase('Kinetic theory of gases; specific heat capacities of gases', 'Specific Heat Capacity'));
    assert(!containsPhrase('heat capacity specific', 'Specific Heat Capacity'), 'order matters');
    assert(!containsPhrase('Projectiles motion', 'Projectile Motor'));
    assert(!containsPhrase('electromagnetic', 'Electro'), 'no substring of a word');
  });
  test('bank chapter labels: leading numbers dropped; a colon names the NCERT parent chapter', () => {
    assert.deepEqual(chapterLabel('1 Motion in a Plane: Vectors'), { whole: 'Motion in a Plane: Vectors', parent: 'Motion in a Plane' });
    assert.deepEqual(chapterLabel('3-4. Matrices and Determinants'), { whole: 'Matrices and Determinants', parent: null });
    assert.equal(squash('  Ideal and  Non-ideal\tSolutions '), 'Ideal and Non-ideal Solutions');
  });
});

// ─── official unit → NCERT ─────────────────────────────────────────────────

describe('official unit → NCERT section', () => {
  test('JEE: a heading named in the unit text, in a tied chapter, is verified with book/class/chapter/section/page provenance', () => {
    const link = unitLink(JEE, 'jee:physics:u02', 'keph103', '3.9');
    assert.equal(link.reviewStatus, 'verified');
    const d = link.data as Record<string, any>;
    assert.equal(d.book.class, '11');
    assert.equal(d.book.subject, 'Physics');
    assert.deepEqual(d.chapter, { number: 3, name: 'Motion in a Plane', code: 'keph103', pdf: 'x/keph103.pdf' });
    assert.deepEqual(d.section, { number: '3.9', name: 'Projectile Motion' });
    assert.deepEqual(d.pages, { start: 12, end: 14, basis: 'chapter-pdf', pdfSha256: 'pdfsha' });
    assert.equal(d.evidence.rule, 'heading-phrase-in-official-text');
    assert.equal(link.versionId, JEE);
  });
  test('NEET: the NEET unit gets its own records; JEE Kinematics does not name scalars and vectors, so only NEET verifies 3.2', () => {
    assert.equal(unitLink(NEET, 'neet:physics:u02', 'keph103', '3.2').reviewStatus, 'verified');
    assert.equal(unitLink(JEE, 'jee:physics:u02', 'keph103', '3.2'), undefined);
    assert.equal(unitLink(NEET, 'neet:biology:u05', 'kebo114', '14.1').reviewStatus, 'verified');
  });
  test('JEE and NEET never share a record; books follow the exam (no Biology for JEE, no Mathematics for NEET)', () => {
    for (const r of built.records) {
      if (r.versionId === JEE || r.versionId === 'unversioned:JEE') assert.notEqual(r.subject, 'Biology', r.identity);
      if (r.versionId === NEET || r.versionId === 'unversioned:NEET') assert.notEqual(r.subject, 'Mathematics', r.identity);
      if (r.data.layer === 'unit-textbook') assert.equal(String(r.data.unitId).split(':')[0], r.versionId === JEE ? 'jee' : 'neet');
    }
  });
  test('a generic heading named outside a tied chapter is only a candidate', () => {
    const link = unitLink(JEE, 'jee:chemistry:u11', 'lech201', '6.6');
    assert.equal(link.reviewStatus, 'candidate');
    assert.equal((link.data as Record<string, any>).evidence.rule, 'heading-phrase-outside-tied-chapter');
  });
  test('the same heading named by two tied units is ambiguous, never assigned to one', () => {
    assert.equal(unitLink(JEE, 'jee:chemistry:u05', 'lech101', '1.5').reviewStatus, 'ambiguous');
    assert.equal(unitLink(JEE, 'jee:chemistry:u06', 'lech101', '1.5').reviewStatus, 'ambiguous');
  });
  test('generic headings (Introduction) are never mapped; a unit without evidence is unmapped', () => {
    assert(!built.records.some((r) => r.data.layer === 'unit-textbook' && (r.data as Record<string, any>).section.name === 'Introduction'));
    const node = built.records.find((r) => r.kind === 'node' && r.identity === 'jee:physics:u18')!;
    assert.equal((node.data as Record<string, any>).textbookStatus, 'unmapped');
  });
  test('no official subtopic IDs are invented: every unit record is an official unit ID from the source', () => {
    const ids = new Set(versions.flatMap((v) => v.units.map((u) => u.id)));
    for (const r of built.records.filter((r) => r.kind === 'node')) assert(ids.has(r.identity));
    for (const r of built.records.filter((r) => r.data.layer === 'unit-textbook')) assert(ids.has(String(r.data.unitId)));
  });
});

// ─── bank node → NCERT ─────────────────────────────────────────────────────

describe('bank node → NCERT section', () => {
  test('a topic named exactly like one section of the bank chapter\'s NCERT chapter is verified', () => {
    const r = bankRecord('JEE', 'Physics', '11th', '2 Motion in a Plane', 'Projectile Motion')!;
    assert.equal(r.reviewStatus, 'verified');
    assert.deepEqual((r.data as Record<string, any>).sections.map((s: any) => [s.chapter.code, s.section.number, s.status]), [['keph103', '3.9', 'verified']]);
    assert.equal(r.identity, '["unversioned:JEE","Physics","11","2 Motion in a Plane","Projectile Motion",""]', 'identity is the 3A node ID');
  });
  test('the existing reviewed vector mapping is reused, not duplicated', () => {
    const r = bankRecord('NEET', 'Physics', '11th', '1 Motion in a Plane: Vectors', 'Fundamentals of Vectors')!;
    assert.equal(r.reviewStatus, 'verified');
    assert.equal((r.data as Record<string, any>).sections[0].evidence.review, 'physics-11-vector-fundamentals-v1');
  });
  test('chapter known but section not: partial, never a guessed section', () => {
    const r = bankRecord('JEE', 'Physics', '11th', 'Motion in a Straight Line', 'Average Velocity and Average Speed')!;
    assert.equal(r.reviewStatus, 'partial');
    assert.equal((r.data as Record<string, any>).reason, 'chapter-only');
    assert.deepEqual((r.data as Record<string, any>).sections, []);
  });
  test('XI and XII stay apart: a Class 11 bank chapter never matches a Class 12 book', () => {
    assert.equal(bankRecord('JEE', 'Physics', '11th', 'Current Electricity', "Ohm's Law")!.reviewStatus, 'unmapped');
    assert.equal(bankRecord('JEE', 'Physics', '12th', 'Current Electricity', 'Electric Current')!.reviewStatus, 'verified');
  });
  test('a bank chapter named by the short title of an NCERT chapter (before its colon) is that chapter', () => {
    const r = bankRecord('JEE', 'Physics', '12th', 'Semiconductor Electronics', 'p-n Junction')!;
    assert.equal(r.reviewStatus, 'verified');
    assert.equal((r.data as Record<string, any>).chapters[0].rule, 'chapter-short-title-equal');
  });
  test('Botany/Zoology cells become Biology nodes (NEET only)', () => {
    const r = bankRecord('NEET', 'Biology', '11th', 'Breathing and Exchange of Gases', 'Mechanism of Breathing')!;
    assert.equal(r.subject, 'Biology');
    assert.equal(r.reviewStatus, 'verified');
    assert.deepEqual((r.data as Record<string, any>).rawLabels, [{ subject: 'Zoology', chapter: 'Breathing and Exchange of Gases', topic: 'Mechanism of Breathing' }]);
    assert.equal(bankRecord('JEE', 'Biology', '11th', 'Breathing and Exchange of Gases', 'Mechanism of Breathing'), undefined);
    assert.equal(bankRecord('NEET', 'Mathematics', '12th', 'Vector Algebra', 'Addition of Vectors'), undefined);
  });
  test('whitespace is normalized when the result is unique; a collision is ambiguous', () => {
    const unique = bankRecord('JEE', 'Chemistry', '12th', 'Solutions', 'Ideal and Non-ideal Solutions')!;
    assert.equal(unique.reviewStatus, 'verified');
    assert.deepEqual((unique.data as Record<string, any>).rawLabels.map((l: any) => l.topic), ['Ideal and  Non-ideal Solutions']);
    const collided = bankRecord('JEE', 'Chemistry', '12th', 'Solutions', 'Types')!;
    assert.equal(collided.reviewStatus, 'ambiguous');
    assert.equal((collided.data as Record<string, any>).reason, 'whitespace-collision');
  });
  test('a bank chapter with no NCERT chapter (removed from the books) is unmapped with a reason', () => {
    const r = bankRecord('NEET', 'Chemistry', '11th', 'States of Matter', '')!;
    assert.equal(r.reviewStatus, 'unmapped');
    assert.equal((r.data as Record<string, any>).reason, 'no-ncert-chapter');
  });
  test('official unit → bank topic: verified only through a verified section or the topic named in the unit', () => {
    const r = built.records.find((r) => r.data.layer === 'unit-bank' && r.versionId === JEE && r.identity === `bank:${JSON.stringify(['Physics', '11', '2 Motion in a Plane', 'Projectile Motion'])}`)!;
    assert.deepEqual((r.data as Record<string, any>).units.map((u: any) => [u.unitId, u.status]), [['jee:physics:u02', 'verified']]);
  });
  test('building twice gives byte-identical records (idempotent input to the import)', () => {
    assert.equal(JSON.stringify(buildMappings(inputs).records), JSON.stringify(built.records));
  });
});

// ─── database ──────────────────────────────────────────────────────────────

let server: MongoMemoryServer, connection: mongoose.Connection, db: Db;
const oid = () => new mongoose.Types.ObjectId();
const q = (over: Record<string, unknown>) => ({ _id: oid(), paperId: oid(), questionNumber: 1, examCategory: 'JEE/NEET', subject: 'Physics', standard: '11th', chapter: '2 Motion in a Plane', topic: 'Projectile Motion',
  section: 'A', questionText: 'Q', optionA: 'a', optionB: 'b', optionC: 'c', optionD: 'd', correctAnswer: 'A', answerType: 'MCQ', difficulty: 'Easy', explanation: 'E', source: '', ...over });
const questions = [
  q({ source: 'JEE Main 2020' }),
  q({ source: 'JEE Main 2021', answerType: 'Numerical', correctAnswer: '4', difficulty: 'Hard' }),
  q({ source: 'NEET 2019', difficulty: 'Medium' }),
  q({ source: '', difficulty: 'Medium' }),
  q({ source: 'Coaching module', answerType: 'Numerical', correctAnswer: '2', difficulty: 'Medium' }),
  q({ source: 'JEE Main 2020', bankCopy: true }),
  q({ source: 'JEE Main 2020', answerType: 'Descriptive' }),
  q({ source: 'JEE Main 2020', subject: 'Chemistry' }),
  q({ source: 'JEE Main 2020', standard: '12th' }),
  q({ source: 'NEET 2020', subject: 'Zoology', chapter: 'Breathing and Exchange of Gases', topic: 'Mechanism of Breathing' }),
  q({ source: 'JEE Main 2022', subject: 'Chemistry', standard: '12th', chapter: 'Solutions', topic: 'Ideal and  Non-ideal Solutions' }),
];
const digest = async () => createHash('sha256').update(JSON.stringify(await db.collection('questions').find().sort({ _id: 1 }).toArray())).digest('hex');
const jeeStudent = { program: 'JEE' as const, track: 'JEE' as const };
const neetStudent = { program: 'NEET' as const, track: 'NEET' as const };
const id = (program: string, subject: string, standard: string, chapter: string, topic: string, subtopic = '') => JSON.stringify([`unversioned:${program}`, subject, standard, chapter, topic, subtopic]);

before(async () => {
  server = await MongoMemoryServer.create();
  connection = await mongoose.createConnection(server.getUri(), { dbName: 'syllabus_mapping_test' }).asPromise();
  db = connection.db!;
  await db.collection('questions').insertMany(questions);
});
after(async () => {
  await connection?.close();
  await server?.stop();
});

describe('import (test database)', () => {
  test('refuses anything but a loopback test database', () => {
    assert.throws(() => assertTestTarget('mongodb+srv://user:pw@cluster0.example.mongodb.net/pcmb'), /loopback/);
    assert.throws(() => assertTestTarget('mongodb://127.0.0.1:27017/pcmb'), /not pcmb/);
    assert.equal(assertTestTarget('mongodb://127.0.0.1:27017/mapping_test'), 'mapping_test');
  });
  test('dry run writes nothing; apply inserts; a second apply changes nothing', async () => {
    const plan = await planImport(db, built.records);
    assert.equal(plan.insert.length, built.records.length);
    assert.equal(await db.collection('ai_syllabus_mappings').countDocuments(), 0, 'planning is read-only');
    const first = await applyImport(db, built.records);
    assert.deepEqual([first.inserted, first.updated], [built.records.length, 0]);
    const second = await applyImport(db, built.records);
    assert.deepEqual([second.inserted, second.updated, second.unchanged], [0, 0, built.records.length]);
    assert.equal(await db.collection('ai_syllabus_mappings').countDocuments(), built.records.length);
  });
  test('stale records are reported and kept unless pruning is asked for', async () => {
    const fewer = built.records.slice(1);
    assert.equal((await planImport(db, fewer)).stale.length, 1);
    assert.equal((await applyImport(db, fewer)).removed, 0);
    assert.equal(await db.collection('ai_syllabus_mappings').countDocuments(), built.records.length);
    await applyImport(db, built.records);
  });
});

describe('learning page answer', () => {
  test('JEE node: verified, indexed NCERT section and correct per-pool/type/difficulty counts', async () => {
    const before = await digest();
    const r = await learningUnit(db, jeeStudent, id('JEE', 'Physics', '11', '2 Motion in a Plane', 'Projectile Motion')) as Record<string, any>;
    assert.equal(r.identity.status, 'ok');
    assert.equal(r.official.status, 'unversioned');
    assert.equal(r.textbook.status, 'available');
    assert.equal(r.textbook.explainable, true);
    assert.deepEqual(r.textbook.sections.map((s: any) => [s.chapter.code, s.section.number, s.pages.start]), [['keph103', '3.9', 12]]);
    // PYQs: JEE 2020 MCQ Easy + JEE 2021 Numerical Hard. NEET 2019 is another exam's paper: never JEE's PYQ, never "other".
    assert.deepEqual(r.questions.counts.pyqs, { total: 2, byType: { MCQ: 1, Numerical: 1 }, byDifficulty: { Easy: 1, Medium: 0, Hard: 1 } });
    // Others: '' and a coaching source. bankCopy, Descriptive, Chemistry and Class 12 copies never count.
    assert.deepEqual(r.questions.counts.others, { total: 2, byType: { MCQ: 1, Numerical: 1 }, byDifficulty: { Easy: 0, Medium: 2, Hard: 0 } });
    assert.equal(r.questions.counts.all.total, 4);
    assert.equal(r.questions.status, 'available');
    assert.deepEqual(r.questions.filters.pools, ['pyqs', 'others', 'all']);
    assert.equal(await digest(), before, 'no question is changed by reading');
  });
  test('NEET node, same labels: NEET PYQs only; Zoology questions count under Biology', async () => {
    const physics = await learningUnit(db, neetStudent, id('NEET', 'Physics', '11', '2 Motion in a Plane', 'Projectile Motion')) as Record<string, any>;
    assert.equal(physics.questions.counts.pyqs.total, 1);
    const bio = await learningUnit(db, neetStudent, id('NEET', 'Biology', '11', 'Breathing and Exchange of Gases', 'Mechanism of Breathing')) as Record<string, any>;
    assert.equal(bio.textbook.status, 'available');
    assert.equal(bio.questions.counts.pyqs.total, 1);
  });
  test('whitespace-normalized node finds the stored spelling for its questions', async () => {
    const r = await learningUnit(db, jeeStudent, id('JEE', 'Chemistry', '12', 'Solutions', 'Ideal and Non-ideal Solutions')) as Record<string, any>;
    assert.equal(r.textbook.status, 'available');
    assert.equal(r.questions.counts.pyqs.total, 1);
  });
  test('wrong exam version, other subject, official version, unknown program and subtopic IDs get a status and no data', async () => {
    const neetIdForJee = await learningUnit(db, jeeStudent, id('NEET', 'Physics', '11', '2 Motion in a Plane', 'Projectile Motion')) as Record<string, any>;
    assert.equal(neetIdForJee.identity.status, 'other-version');
    assert.equal(neetIdForJee.textbook, undefined);
    assert.equal((await learningUnit(db, jeeStudent, id('JEE', 'Biology', '11', 'Breathing and Exchange of Gases', 'Mechanism of Breathing')) as Record<string, any>).identity.status, 'other-subject');
    assert.equal((await learningUnit(db, jeeStudent, JSON.stringify([JEE, 'Physics', '11', '2 Motion in a Plane', 'Projectile Motion', '']))).identity.status, 'unsupported-version');
    assert.equal((await learningUnit(db, { program: 'MHT_CET_PCM' as const, track: 'General' as const }, id('MHT_CET_PCM', 'Physics', '11', '2 Motion in a Plane', 'Projectile Motion'))).identity.status, 'unsupported-version');
    assert.equal((await learningUnit(db, jeeStudent, id('JEE', 'Physics', '11', '2 Motion in a Plane', 'Projectile Motion', 'Range'))).identity.status, 'unsupported-subtopic');
    assert.equal((await learningUnit(db, jeeStudent, '{not json')).identity.status, 'invalid');
  });
  test('an unversioned student with no program is not treated as JEE or NEET', async () => {
    const r = await learningUnit(db, {}, id('JEE', 'Physics', '11', '2 Motion in a Plane', 'Projectile Motion')) as Record<string, any>;
    assert.equal(r.identity.status, 'other-version');
    assert.equal(r.identity.version, 'unversioned:unknown');
  });
  test('verified section without usable stored text: not indexed (no explanation offered)', async () => {
    const node = (readNodeId(id('JEE', 'Physics', '11', 'Motion in a Plane', 'Uniform Circular Motion')) as any).node;
    assert.equal((await nodeTextbook(db, node)).status, 'not-indexed');
    assert.equal(await explanationSection(db, node), null);
  });
  test('missing mapping, partial, ambiguous and unmapped states', async () => {
    const status = async (program: string, s: string, c: string, ch: string, t: string) => (await learningUnit(db, program === 'JEE' ? jeeStudent : neetStudent, id(program, s, c, ch, t)) as Record<string, any>).textbook.status;
    assert.equal(await status('JEE', 'Physics', '11', 'Rotational Motion', 'Torque'), 'unmapped', 'not in the import');
    assert.equal(await status('JEE', 'Physics', '11', 'Motion in a Straight Line', 'Average Velocity and Average Speed'), 'partial');
    assert.equal(await status('JEE', 'Physics', '11', "Current Electricity", "Ohm's Law"), 'unmapped');
    assert.equal(await status('JEE', 'Chemistry', '12', 'Solutions', 'Types'), 'ambiguous');
    const collided = await learningUnit(db, jeeStudent, id('JEE', 'Chemistry', '12', 'Solutions', 'Types')) as Record<string, any>;
    assert.equal(collided.questions.status, 'ambiguous', 'a collided node is not counted under either spelling');
  });
  test('explanations use only a single verified, indexed section, by NCERT number', async () => {
    const node = (readNodeId(id('JEE', 'Physics', '11', '1 Motion in a Plane: Vectors', 'Fundamentals of Vectors')) as any).node;
    assert.deepEqual(await explanationSection(db, node), { chapterNumber: 3, sectionNumber: '3.2' });
    const partial = (readNodeId(id('JEE', 'Physics', '11', 'Motion in a Straight Line', 'Average Velocity and Average Speed')) as any).node;
    assert.equal(await explanationSection(db, partial), null);
  });
  test('official JEE unit → sections, verified bank topics and their counts; a NEET student cannot open it', async () => {
    const r = await resolveOfficialUnit(db, 'jee:physics:u02', 'JEE', 'JEE') as Record<string, any>;
    assert.equal(r.status, 'ok');
    assert(r.sections.some((s: any) => s.status === 'verified' && s.chapter.code === 'keph103' && s.section.number === '3.9'));
    assert(r.bankNodes.some((n: any) => n.status === 'verified' && n.node.topic === 'Projectile Motion'));
    assert.equal(r.questions.pyqs.total, 2);
    assert.equal((await resolveOfficialUnit(db, 'jee:physics:u02', 'NEET', 'NEET')).status, 'other-program');
    assert.equal((await resolveOfficialUnit(db, 'neet:biology:u05', 'NEET', 'NEET') as Record<string, any>).sections.filter((s: any) => s.status === 'verified').length, 2);
  });
  test('an empty mapping collection reports not-imported, not "no material"', async () => {
    await db.collection('ai_syllabus_mappings').rename('ai_syllabus_mappings_aside');
    try {
      const r = await learningUnit(db, jeeStudent, id('JEE', 'Physics', '11', '2 Motion in a Plane', 'Projectile Motion')) as Record<string, any>;
      assert.equal(r.textbook.status, 'not-imported');
      assert.equal(r.questions.counts.pyqs.total, 2, 'questions still come from the bank');
    } finally {
      await db.collection('ai_syllabus_mappings_aside').rename('ai_syllabus_mappings');
    }
  });
});
