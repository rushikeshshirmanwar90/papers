// Stored explanations (src/lib/ai-learning/explanation-store.ts): a topic is explained by the model once, kept in
// pcmb.ai_topic_explanations, and served from there afterwards. In-memory MongoDB and a stand-in model only.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, type Db } from 'mongodb';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:1/unused';
process.env.AI_LEARNING_OLLAMA_MODEL = 'stand-in:1b';
process.env.AI_LEARNING_OLLAMA_URL = 'http://127.0.0.1:11434';
const { explain, resetExplainLimits, PROMPT_VERSION } = await import('../src/lib/ai-learning/explain');
const { EXPLANATIONS, explanationId } = await import('../src/lib/ai-learning/explanation-store');

const context = { passages: '[Section 10.5 Interference]\nFringes are bright and dark bands.', fingerprint: 'f'.repeat(64), selectedChars: 60, quality: { flags: [] },
  source: { standard: '12th', subject: 'Physics', chapter: 'Wave Optics', chapterNumber: '10', topic: 'Interference', topicNumber: '10.5', field: 'pdf' as const } };
const area = (level: string | null = null) => ({ title: 'YDSE', subject: 'Physics', chapter: 'Wave Optics', topic: 'YDSE', standard: '12th', exam: 'JEE', understanding: level ? { name: level } : null });
let calls = 0;
const model = (text: string) => (async () => { calls++; return new Response(JSON.stringify({ response: text, done_reason: 'stop' }), { status: 200 }); }) as typeof fetch;

let server: MongoMemoryServer, client: MongoClient, db: Db;
before(async () => { server = await MongoMemoryServer.create(); client = await MongoClient.connect(server.getUri()); db = client.db('store_test'); });
after(async () => { await client?.close(); await server?.stop(); });
beforeEach(async () => { resetExplainLimits(); calls = 0; await db.collection(EXPLANATIONS).deleteMany({}); });

test('generated once, stored, then served from the store without the model', async () => {
  const first = await explain('me:a', area(), 'simpler', context, model('Fringes explained.'), db);
  assert.equal(first.text, 'Fringes explained.');
  assert.equal(calls, 1);
  const docs = await db.collection(EXPLANATIONS).find().toArray();
  assert.equal(docs.length, 1);
  assert.equal(docs[0]._id as unknown as string, explanationId(PROMPT_VERSION, 'stand-in:1b', 'simpler', null, context.fingerprint, area()));
  assert.deepEqual([docs[0].origin, docs[0].level, docs[0].mode, docs[0].grounded, docs[0].fingerprint], ['live', null, 'simpler', true, context.fingerprint]);
  assert.equal(docs[0].value.text, 'Fringes explained.');

  resetExplainLimits(); // a restarted server: the memory cache is empty
  const again = await explain('me:b', area(), 'simpler', context, model('SHOULD NOT RUN'), db);
  assert.equal(again.text, 'Fringes explained.');
  assert.equal(again.grounded, true);
  assert.equal(calls, 1, 'served from the store');
});

test("a student's level: their own stored explanation, else the level-neutral one; a new one is stored for their level", async () => {
  await explain('batch', area(), 'simpler', context, model('Neutral text.'), db, 'batch');
  resetExplainLimits();
  assert.equal((await explain('me:w', area('Weak'), 'simpler', context, model('x'), db)).text, 'Neutral text.', 'neutral serves any level');
  await db.collection(EXPLANATIONS).deleteMany({});
  resetExplainLimits();
  await explain('me:w', area('Weak'), 'simpler', context, model('Weak-level text.'), db);
  const doc = await db.collection(EXPLANATIONS).findOne({});
  assert.deepEqual([doc!.level, doc!.origin], ['Weak', 'live']);
  resetExplainLimits();
  assert.equal((await explain('me:s', area('Strong'), 'simpler', context, model('Strong-level text.'), db)).text, 'Strong-level text.', 'another level is generated, not given the Weak one');
});

test('new passages, another mode or a general explanation are never served an old one', async () => {
  await explain('me:a', area(), 'simpler', context, model('Old passages.'), db);
  resetExplainLimits();
  assert.equal((await explain('me:a', area(), 'simpler', { ...context, fingerprint: 'e'.repeat(64) }, model('New passages.'), db)).text, 'New passages.');
  resetExplainLimits();
  assert.equal((await explain('me:a', area(), 'example', context, model('Example mode.'), db)).text, 'Example mode.');
  resetExplainLimits();
  assert.equal((await explain('me:a', area(), 'simpler', null, model('General text.'), db)).text, 'General text.');
  resetExplainLimits();
  assert.equal((await explain('me:a', { ...area(), topic: 'Diffraction', title: 'Diffraction' }, 'simpler', null, model('Other topic.'), db)).text, 'Other topic.', 'general explanations are per topic');
  assert.equal(calls, 5);
});

test('without a database, or when the store fails, the model answers as before', async () => {
  assert.equal((await explain('me:a', area(), 'simpler', context, model('No store.'))).text, 'No store.');
  resetExplainLimits();
  const broken = { collection: () => { throw new Error('down'); } } as unknown as Db;
  assert.equal((await explain('me:a', area(), 'simpler', context, model('Store down.'), broken)).text, 'Store down.');
  assert.equal(calls, 2);
});
