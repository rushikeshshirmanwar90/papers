import test from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from 'mongodb';
import type { TextbookRequest } from '../src/lib/ai-learning/textbook-context';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:1/unused';
const { retrieveTextbookContext, validateTextbookText, selectTextbookPassages, hasScrambledFontEncoding } = await import('../src/lib/ai-learning/textbook-context');
const { readTextbookSections } = await import('../src/lib/syllabus-mapping/sources');

// The PDF font shift seen in pcmb.textbooks (Chemistry 11th Ch 8, kech202): every glyph code is 29 below the real character.
const scramble = (s: string) => s.replace(/[a-z]/g, c => String.fromCharCode(c.charCodeAt(0) - 29));
const database = (rows: unknown[]) => ({ databaseName: 'pcmb', collection: () => ({ aggregate: () => ({ toArray: async () => rows }) }) }) as unknown as Db;

// Stored samples, verbatim from reports/textbook-audit/textbook-audit-2026-11-20T18-25-00-189Z.json.
const stored = {
  '8.1': '8.1 general intrOductiOn oUJDQLF FRPSRXQGV DUH YLWDO IRU VXVWDLQLQJ OLIH RQ HDUWK DQG LQFOXGH FRPSOH[ PROHFXOHV OLNH JHQHWLF LQIRUPDWLRQ EHDULQJ GHR[\\ULERQXFOHLF DFLG dna DQG SURWHLQV WKDW FRQVWLWXWH',
  '8.2': '8.2 tetraValence OF carBOn: shaPes OF Organic cOmPOunds 8.2.1 the shapes of carbon compounds tKH NQRZOHGJH RI IXQGDPHQWDO FRQFHSWV RI PROHFXODU VWUXFWXUH KHOSV LQ XQGHUVWDQGLQJ DQG SUHGLFWLQJ WKH SURS',
  '8.3': '8.3 structural rePresentatiOns OF Organic cOmPOunds 8.3.1 complete, condensed and Bond-line structural Formulas sWUXFWXUHV RI RUJDQLF FRPSRXQGV DUH UHSUHVHQWHG LQ VHYHUDO ZD\\V tKH /HZLs sWUXFWXUH RU',
};

// 8.2 as stored: a readable heading and sub-heading that satisfy every other check, then scrambled prose.
const tetravalenceProse = 'The knowledge of fundamental concepts of molecular structure helps in understanding and predicting the properties of organic compounds. The tetravalence of carbon and the formation of covalent bonds by it are explained in terms of its electronic configuration and the hybridisation of s and p orbitals. The shapes of carbon compounds such as methane, ethene and ethyne follow from this hybridisation, and these shapes decide the reactivity of the compounds.';
const scrambledSection = `8.2 Tetravalence of Carbon: Shapes of Organic Compounds\n8.2.1 The Shapes of Carbon Compounds tetravalence carbon shapes organic compounds\n${scramble(tetravalenceProse)}`;
const readableSection = `8.2 Tetravalence of Carbon: Shapes of Organic Compounds\n${tetravalenceProse}`;

test('the stored scrambled Chemistry sections are detected', () => {
  for (const [number, text] of Object.entries(stored)) {
    assert.equal(hasScrambledFontEncoding(text), true, number);
    assert(validateTextbookText(text, 'Organic Compounds', number).flags.includes('scrambled-font-encoding'), number);
  }
});

test('scrambled prose blocks a section that every other check accepts', () => {
  // Without the scrambled body the same section is accepted, so only the new check rejects it.
  assert.deepEqual(validateTextbookText(readableSection, 'Tetravalence of Carbon: Shapes of Organic Compounds', '8.2'), { reliable: true, flags: [] });
  const quality = validateTextbookText(scrambledSection, 'Tetravalence of Carbon: Shapes of Organic Compounds', '8.2');
  assert.deepEqual(quality, { reliable: false, flags: ['scrambled-font-encoding'] });
});

test('a single scrambled paragraph inside readable prose still blocks the section', () => {
  const mixed = `${readableSection}\n\n${scramble('The hybridisation of carbon decides the shape of these molecules.')}`;
  assert.equal(validateTextbookText(mixed, 'Tetravalence of Carbon: Shapes of Organic Compounds', '8.2').reliable, false);
});

test('scrambled text never reaches an explanation prompt', async () => {
  const request: TextbookRequest = { exam: 'JEE', standard: '11', subject: 'Chemistry', chapter: { number: 8 }, topic: { number: '8.2' } };
  const row = { standard: '11th', subject: 'Chemistry', chapter: 'Organic Chemistry: Some Basic Principles and Techniques', chapterNumber: 8, topic: 'Tetravalence of Carbon: Shapes of Organic Compounds', topicNumber: '8.2', subtopics: [] };
  const context = await retrieveTextbookContext(request, database([{ ...row, content: readableSection, text: '' }]));
  assert.match(context.passages, /tetravalence of carbon/);
  await assert.rejects(retrieveTextbookContext(request, database([{ ...row, content: scrambledSection, text: '' }])), (e: { status?: number }) => e.status === 422);
  // The text fallback used when content is blank is checked the same way.
  await assert.rejects(retrieveTextbookContext(request, database([{ ...row, content: ' ', text: scrambledSection }])), (e: { status?: number }) => e.status === 422);
});

test('the syllabus-mapping import does not count scrambled sections as retrievable', async () => {
  const base = { bookId: 'b', bookCodes: ['kech2'], title: 'Chemistry Part II', standard: '11th', subject: 'Chemistry', exams: ['jee'], chapterNumber: 8, chapter: 'Organic Chemistry', code: 'kech202', sectionNumber: '8.2', section: 'Tetravalence of Carbon: Shapes of Organic Compounds', text: '' };
  const [readable, scrambled] = await readTextbookSections(database([{ ...base, content: readableSection }, { ...base, content: scrambledSection }]));
  assert.equal(readable.retrievable, true);
  assert.equal(scrambled.retrievable, false);
  assert(scrambled.flags.includes('scrambled-font-encoding'));
});

test('valid chemistry, physics and maths notation is not mistaken for scrambled text', () => {
  const valid = [
    'Ethanoic acid, CH3COOH, reacts with NaOH. KMnO4 and K2Cr2O7 are oxidising agents; H2SO4, HNO3 and HCl are strong acids. IUPAC names follow the rules of the IUPAC system.',
    'SN1 and SN2 reactions of CH3CH2Br. NADPH and ATP drive the Calvin cycle; DNA and RNA store genetic information. CFC and NOX emissions deplete ozone.',
    'In SI units the emf is measured in volts. The MKS and CGS systems differ. LCR circuits resonate. The NCERT text uses SI units.',
    'In triangle PQR, the segments RQ and PQ meet at Q. In square EFGH the diagonal EH bisects angle FEG. If ABC is a matrix and |A| = 0, then A is singular. Let AB = BA.',
    'KINEMATIC EQUATIONS FOR UNIFORMLY ACCELERATED MOTION. THE LAWS OF CHEMICAL COMBINATION. AND, OR and NOT gates. THE SHAPES OF CARBON COMPOUNDS ARE TETRAHEDRAL.',
    'The functions f(x) = x² + 3x and g(x) = sin x are continuous. ∫ f(x) dx = F(x) + C where C is the constant. dy/dx = 2x + 3 and d²y/dx² = 2.',
    'Bond-line structures of 2-methylbutane, CH3–CH(CH3)–CH2–CH3. The pKa values are 4.76 and 9.25; Kw = 1.0 × 10⁻¹⁴ at 298 K. ΔG = ΔH – TΔS.',
  ];
  for (const text of valid) assert.equal(hasScrambledFontEncoding(text), false, text);
  // A full maths section with matrix and segment labels keeps its existing acceptance.
  const matrices = '3.2 Matrix\nA matrix is an ordered rectangular array of numbers or functions. The numbers or functions are called the elements or the entries of the matrix. We denote matrices by capital letters such as A, B, C and ABC. A matrix having m rows and n columns is called a matrix of order m × n. In a triangle PQR the coordinates of P, Q and R can be written as the rows of a matrix, and the segment RQ then corresponds to the difference of two rows.';
  assert.deepEqual(validateTextbookText(matrices, 'Matrix', '3.2'), { reliable: true, flags: [] });
  assert.match(selectTextbookPassages(matrices, 'Matrix'), /segment RQ/);
});
