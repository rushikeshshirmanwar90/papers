import test from 'node:test';
import assert from 'node:assert/strict';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:1/unused'; // module-load check only; nothing connects
const { buildPrompt: groundedPrompt, explain: groundedExplain, cleanOutput, isPrivateHost, readExplainRequest, resetExplainLimits, EXPLAIN_NOTICE, GENERAL_NOTICE } = await import('../src/lib/ai-learning/explain');

const context = { passages: 'Dimensional analysis compares the dimensions of physical quantities to check consistent equations.', fingerprint: 'fixture-source-v1', source: { standard: '11th', subject: 'Physics', chapter: 'Units and Measurements', chapterNumber: '1', topic: 'Dimensional Analysis', topicNumber: '1.1', field: 'content' as const }, quality: { flags: [] }, selectedChars: 98 };
const buildPrompt = (area: Parameters<typeof groundedPrompt>[0], mode: Parameters<typeof groundedPrompt>[1]) => groundedPrompt(area, mode, context);
const explain = (student: string, area: Parameters<typeof groundedExplain>[1], mode: Parameters<typeof groundedExplain>[2], fetchImpl: typeof fetch) => groundedExplain(student, area, mode, context, fetchImpl);
const area = { title: 'Dimensional Analysis', subject: 'Physics', chapter: 'Units and Measurements', topic: 'Measurement foundations', understanding: { name: 'Foundation' } };
const ok = (response: unknown, seen: { body?: string; url?: string } = {}) => (async (url: URL | string, init?: RequestInit) => {
  seen.url = String(url); seen.body = String(init?.body);
  return new Response(JSON.stringify({ response }), { status: 200 });
}) as typeof fetch;
const env = (patch: Record<string, string | undefined>, run: () => Promise<void>) => async () => {
  const old = { ...process.env };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetExplainLimits();
  try { await run(); } finally { process.env = old; }
};

test('requests accept only the three modes and a topic', () => {
  assert.deepEqual(readExplainRequest({ cell: 'a', mode: 'example' }), { cell: 'a', mode: 'example' });
  for (const bad of [null, {}, { cell: 'a', mode: 'essay' }, { cell: '', mode: 'simpler' }]) assert.throws(() => readExplainRequest(bad), /Choose/);
});

test('the prompt uses topic names and level only, and forbids citations', () => {
  const prompt = buildPrompt(area, 'simpler');
  assert.match(prompt, /Dimensional Analysis/); assert.match(prompt, /Foundation/); assert.match(prompt, /Do not cite NCERT/);
  assert.doesNotMatch(buildPrompt({ ...area, understanding: null }, 'detailed'), /Foundation level/);
  assert.match(buildPrompt({ ...area, exam: 'NEET' }, 'simpler'), /Exam: NEET\. Subject: Physics/);
  // Only exam, subject, chapter, topic, level and mode: no identifiers, tokens or answers can appear.
  const sent = buildPrompt({ ...area, exam: 'JEE', key: 'secret-cell-key', studentId: 'synthetic-02', questionText: 'Q?' } as typeof area, 'example');
  assert.doesNotMatch(sent, /secret-cell-key|synthetic-02|Q\?/);
});

test('generation is off until an installed model is named', env({ AI_LEARNING_OLLAMA_MODEL: undefined }, async () => {
  await assert.rejects(explain('me:one', area, 'simpler', ok('text')), (e: { status?: number }) => e.status === 503);
}));

test('a generated answer carries the grounded AI notice and uses the configured local model', env({ AI_LEARNING_OLLAMA_MODEL: 'installed-model', AI_LEARNING_OLLAMA_URL: undefined }, async () => {
  const seen: { body?: string; url?: string } = {};
  const out = await explain('me:one', area, 'example', ok('  Step 1... ', seen));
  assert.equal(out.text, 'Step 1...'); assert.equal(out.notice, EXPLAIN_NOTICE);
  assert.equal(JSON.parse(seen.body!).model, 'installed-model'); assert.equal(JSON.parse(seen.body!).stream, false);
  assert.match(seen.url!, /^http:\/\/127\.0\.0\.1:11434\/api\/generate$/);
}));

test('the model may run on our own private network (LAN or Tailscale), never on a public host', env({ AI_LEARNING_OLLAMA_MODEL: 'm' }, async () => {
  for (const host of ['127.0.0.1', 'localhost', '10.0.0.5', '172.20.1.1', '192.168.1.9', '100.101.240.2', '[fd7a:115c:a1e0::1]', 'ollama', 'ai-box']) assert.equal(isPrivateHost(host), true, host);
  for (const host of ['example.com', '8.8.8.8', '100.128.0.1', '172.32.0.1', '11.0.0.1', '10.0.0.256', '[2001:db8::1]', '100.101.240.2.example.com', 'ollama.example.com', '-ollama']) assert.equal(isPrivateHost(host), false, host);
  const seen: { url?: string } = {};
  process.env.AI_LEARNING_OLLAMA_URL = 'http://100.101.240.2:11434';
  await explain('me:vps', area, 'simpler', ok('From the server.', seen));
  assert.equal(seen.url, 'http://100.101.240.2:11434/api/generate');
}));

test('public endpoints, empty output and model errors never return invented text', env({ AI_LEARNING_OLLAMA_MODEL: 'm' }, async () => {
  process.env.AI_LEARNING_OLLAMA_URL = 'http://example.com:11434';
  await assert.rejects(explain('me:a', area, 'simpler', ok('x')), (e: { status?: number }) => e.status === 503);
  process.env.AI_LEARNING_OLLAMA_URL = 'http://8.8.8.8:11434';
  await assert.rejects(explain('me:a2', area, 'simpler', ok('x')), (e: { status?: number }) => e.status === 503);
  delete process.env.AI_LEARNING_OLLAMA_URL;
  await assert.rejects(explain('me:b', area, 'simpler', ok('   ')), (e: { status?: number }) => e.status === 503);
  await assert.rejects(explain('me:c', area, 'simpler', (async () => { throw new Error('down'); }) as typeof fetch), (e: { status?: number }) => e.status === 503);
  await assert.rejects(explain('me:d', area, 'simpler', (async () => new Response('', { status: 500 })) as typeof fetch), (e: { status?: number }) => e.status === 503);
}));

test('requests are rate limited per student', env({ AI_LEARNING_OLLAMA_MODEL: 'm' }, async () => {
  const topic = (i: number) => ({ ...area, key: `cell-${i}`, title: `Topic ${i}` });
  for (let i = 0; i < 6; i++) await explain('me:busy', topic(i), 'simpler', ok('fine'));
  await assert.rejects(explain('me:busy', topic(99), 'simpler', ok('fine')), (e: { status?: number }) => e.status === 429);
  await explain('me:other', topic(99), 'simpler', ok('fine'));
  await explain('me:busy', topic(0), 'simpler', ok('never called')); // cached: no inference, not throttled
}));

test('thinking is disabled, never returned, and output is bounded per mode', env({ AI_LEARNING_OLLAMA_MODEL: 'm' }, async () => {
  const seen: { body?: string } = {};
  const fetchImpl = (async (_u: unknown, init?: RequestInit) => { seen.body = String(init?.body); return new Response(JSON.stringify({ response: 'Answer.', thinking: 'secret reasoning' })); }) as typeof fetch;
  const out = await explain('me:t', area, 'detailed', fetchImpl);
  assert.equal(JSON.parse(seen.body!).think, false);
  assert(JSON.parse(seen.body!).options.num_predict <= 600);
  assert(!JSON.stringify(out).includes('secret reasoning'));
}));

test('inline reasoning tags are removed and a truncated reply ends on a full sentence', () => {
  assert.equal(cleanOutput('<think>hidden</think>Visible text.', false).text, 'Visible text.');
  assert.equal(cleanOutput('<think>never closed', false).text, '');
  assert.equal(cleanOutput('One idea here. Another idea here. A third that was cut o', true).text, 'One idea here. Another idea here.');
  // A heading the token budget ran out under, or a half-written point, is dropped.
  const cut = cleanOutput('## Key points\n- Bright lines are equally spaced.\n- Energy is not lost.\n## Remember\nThe sp', true);
  assert.deepEqual(cut.sections, [{ title: 'Key points', kind: 'points', blocks: [{ type: 'bullets', items: [{ text: 'Bright lines are equally spaced.' }, { text: 'Energy is not lost.' }] }] }]);
});

test('identical requests are cached and concurrent ones share one generation', env({ AI_LEARNING_OLLAMA_MODEL: 'm' }, async () => {
  let calls = 0;
  const slow = (async () => { calls++; await new Promise(r => setTimeout(r, 20)); return new Response(JSON.stringify({ response: 'Once.' })); }) as typeof fetch;
  const [a, b] = await Promise.all([explain('me:x', area, 'example', slow), explain('me:y', area, 'example', slow)]);
  assert.equal(a.text, 'Once.'); assert.equal(b.text, 'Once.');
  await explain('me:x', area, 'example', slow);
  assert.equal(calls, 1);
  await explain('me:x', area, 'simpler', slow); // another mode is a different explanation
  assert.equal(calls, 2);
  await explain('me:x', { ...area, understanding: { name: 'Advanced' } }, 'simpler', slow); // another level too
  assert.equal(calls, 3);
}));

test('the reply comes back as headed sections, with a plain-text version for older app builds', () => {
  const out = cleanOutput('## In one line\nForce is a **push or pull**.\n## Key formula\n$$F = ma$$\n- $F$: force in newtons\n## Key points\n- It changes motion.\n- It is a vector.', false);
  assert.deepEqual(out.sections.map(s => s.kind), ['summary', 'formula', 'points']);
  assert.equal(out.text, 'In one line\nForce is a push or pull.\n\nKey formula\n$$F = ma$$\n• $F$: force in newtons\n\nKey points\n• It changes motion.\n• It is a vector.');
});

test('every style and level shares one prompt prefix through the passage, so a style switch reuses the model\'s prompt cache', () => {
  const prompts = [buildPrompt(area, 'simpler'), buildPrompt(area, 'example'), buildPrompt({ ...area, understanding: null }, 'detailed')];
  const end = prompts[0].indexOf(JSON.stringify(context.passages)) + JSON.stringify(context.passages).length;
  assert(end > JSON.stringify(context.passages).length, 'the passage is in the prompt');
  for (const p of prompts) assert.equal(p.slice(0, end), prompts[0].slice(0, end));
  assert.notEqual(prompts[0].slice(end), prompts[1].slice(end), 'the style instructions follow the passage');
});

test('the model is kept loaded between requests', env({ AI_LEARNING_OLLAMA_MODEL: 'm' }, async () => {
  const seen: { body?: string } = {};
  await explain('me:k', area, 'simpler', ok('Answer.', seen));
  assert.equal(JSON.parse(seen.body!).keep_alive, '30m');
}));

test('on a server shared with the API, generation uses only the CPU threads it is given', env({ AI_LEARNING_OLLAMA_MODEL: 'm', AI_LEARNING_OLLAMA_THREADS: undefined }, async () => {
  const seen: { body?: string } = {};
  await explain('me:n', area, 'simpler', ok('Answer.', seen));
  assert.equal(JSON.parse(seen.body!).options.num_thread, undefined, 'unset: Ollama decides');
  process.env.AI_LEARNING_OLLAMA_THREADS = '3'; resetExplainLimits();
  await explain('me:n', area, 'example', ok('Answer.', seen));
  assert.equal(JSON.parse(seen.body!).options.num_thread, 3);
  process.env.AI_LEARNING_OLLAMA_THREADS = 'all'; resetExplainLimits();
  await explain('me:n', area, 'detailed', ok('Answer.', seen));
  assert.equal(JSON.parse(seen.body!).options.num_thread, undefined, 'a bad value is ignored');
}));

test('with no textbook passage the prompt asks for a general explanation from standard knowledge, still scoped and student-free', () => {
  const prompt = groundedPrompt({ ...area, exam: 'JEE', standard: '11', key: 'secret-cell-key' } as typeof area, 'example', null);
  assert.match(prompt, /No textbook passage is available for this topic/);
  assert.match(prompt, /if you are not sure of something, say so instead of guessing/);
  assert.match(prompt, /Exam: JEE\. Subject: Physics\. Chapter: Units and Measurements\. Topic: Measurement foundations/);
  assert.match(prompt, /Class: 11\./);
  assert.match(prompt, /Foundation level/);
  assert.match(prompt, /start directly with the problem/);
  assert.match(prompt, /## Problem[^]*## Solution[^]*## Answer/);
  assert.doesNotMatch(prompt, /TEXTBOOK_DATA_JSON|secret-cell-key/);
});

test('a general explanation is labelled as not from the textbook; a grounded one names its source', env({ AI_LEARNING_OLLAMA_MODEL: 'm' }, async () => {
  resetExplainLimits();
  const seen: { body?: string } = {};
  const general = await groundedExplain('me:g', area, 'simpler', null, ok('General answer.', seen));
  assert.equal(general.grounded, false); assert.equal(general.notice, GENERAL_NOTICE); assert.equal(general.source, undefined);
  assert.doesNotMatch(JSON.parse(seen.body!).prompt, /TEXTBOOK_DATA_JSON/);
  const grounded = await groundedExplain('me:g', area, 'simpler', context, ok('Grounded answer.'));
  assert.equal(grounded.grounded, true); assert.equal(grounded.notice, EXPLAIN_NOTICE); assert.equal(grounded.source?.topicNumber, '1.1');
  assert.equal(grounded.text, 'Grounded answer.', 'a general reply is never served for the grounded request');
}));

test('an incomplete textbook context is still refused, never silently explained in general', env({ AI_LEARNING_OLLAMA_MODEL: 'm' }, async () => {
  for (const bad of [{ ...context, passages: '' }, { ...context, fingerprint: '' }, undefined]) {
    await assert.rejects(groundedExplain('me:b', area, 'simpler', bad as never, ok('x')), (e: { status?: number }) => e.status === 422);
  }
}));
