// Quest AI through the real background queue: a real Redis (TEST_REDIS_URL), a real BullMQ worker running
// the app's own `ai` handlers, an in-memory MongoDB and a fake model. Nothing leaves the machine.
// Skipped without TEST_REDIS_URL.
// Run with: docker run --rm -p 6390:6379 redis:7.4-alpine
//           TEST_REDIS_URL=redis://127.0.0.1:6390 npx tsx --test tests/quest-ai-queue.test.ts
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { NextRequest } from "next/server";

const url = process.env.TEST_REDIS_URL;
const skip = url ? false : "set TEST_REDIS_URL to run against a real Redis";
const prefix = `quest-ai-test-${process.pid}-${Date.now()}`;
const BASE = "http://localhost:3000";
const MIN = 60_000;
const HOUR = 60 * MIN;

/* eslint-disable @typescript-eslint/no-explicit-any */
let mongod: MongoMemoryReplSet;
let admin: Redis | undefined;
let m: Awaited<ReturnType<typeof load>>;
let worker: Worker | undefined;
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};

async function load() {
  const [questionRoute, jobsRoute, hideRoute, auth, db, marking, insights, queue, jobs, queues, presence, registry, redis, limits, quality, qq] = await Promise.all([
    import("@/app/api/tests/[id]/questions/[index]/explanation/route"),
    import("@/app/api/ai-learning/jobs/[id]/route"),
    import("@/app/api/ai-learning/content/[id]/hide/route"),
    import("@/lib/auth"),
    import("@/lib/db"),
    import("@/lib/marking"),
    import("@/lib/quest-ai/test-insights"),
    import("@/lib/quest-ai/queue"),
    import("@/lib/quest-ai/jobs"),
    import("@/lib/infra/queues"),
    import("@/lib/infra/presence"),
    import("@/worker/registry"),
    import("@/lib/infra/redis"),
    import("@/lib/quest-ai/limits"),
    import("@/lib/quest-ai/quality"),
    import("@/lib/quest-ai/question-explain"),
  ]);
  return {
    questionRoute, jobsRoute, hideRoute, auth, db, marking, insights, queue, jobs, queues, presence, registry, redis, limits, quality, qq,
    mongoose: (await import("mongoose")).default,
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    Batch: (await import("@/models/Batch")).default,
    TestRoom: (await import("@/models/TestRoom")).default,
    TestAttempt: (await import("@/models/TestAttempt")).default,
  };
}

const QUESTIONS = [
  { chapter: "Motion in a Plane", topic: "Projectile Motion", correctAnswer: "A" },
  { chapter: "Motion in a Plane", topic: "Projectile Motion", correctAnswer: "B" },
  { chapter: "Laws of Motion", topic: "Newton's Laws", correctAnswer: "C" },
  { chapter: "Laws of Motion", topic: "Newton's Laws", correctAnswer: "D" },
].map((q, i) => ({
  subject: "Physics", standard: "11th", chapter: q.chapter, topic: q.topic,
  questionText: `Question ${i} about ${q.topic}`, optionA: "one", optionB: "two", optionC: "three", optionD: "four",
  answerType: "MCQ", correctAnswer: q.correctAnswer, explanation: `Worked solution ${i}`, diagramUrls: [],
}));

const GOOD_MCQ = (key: string, wrong: string[]) =>
  [`## Correct answer`, `Option ${key} is correct. The **key idea** is simple.`, `## Solution`, `1. Read the **question**.`, `2. Apply the **rule**.`, `## Why the other options are wrong`, ...wrong.map((l) => `- **Option ${l}**: A **sign** mistake leads here.`), `## Avoid the trap`, `Check the **units** first.`].join("\n");
const GOOD_TOPIC = ["## What it means", "A ball thrown at an angle follows a **curved path** called a parabola.", "## Key ideas", "- The **horizontal** speed stays the same.", "- The **vertical** speed changes by g each second.", "## Try this", "1. Split the speed into two parts.", "2. Work out each part on its own."].join("\n");

/** A fake Ollama: answers with `reply(prompt)` and records the prompts. */
let calls = 0;
let reply: (prompt: string) => string = () => "";
const realFetch = globalThis.fetch;
const fakeOllama = (async (input: URL | string, init?: RequestInit) => {
  if (!String(input).includes("/api/generate")) return realFetch(input, init);
  calls++;
  return new Response(JSON.stringify({ response: reply(JSON.parse(String(init?.body)).prompt as string), done_reason: "stop" }), { status: 200 });
}) as typeof fetch;

before(async () => {
  if (!url) return;
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1, configSettings: { electionTimeoutMillis: 3000 } } });
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "quest_ai_queue";
  process.env.JWT_SECRET = "quest-ai-test-jwt-secret-0123456789abcdef";
  for (const name of Object.keys(process.env)) if (name.startsWith("REDIS_") || name === "QUEUES_DISABLED") delete process.env[name];
  process.env.REDIS_URL = url;
  process.env.REDIS_PREFIX = prefix;
  process.env.AI_LEARNING_OLLAMA_MODEL = "queue-test-model";
  process.env.QUEST_AI_PREGEN_PER_NIGHT = "2"; // read when jobs.ts loads
  admin = new Redis(url);
  m = await load();
  await m.db.connectDB();
  await seed();
  globalThis.fetch = fakeOllama;
});

after(async () => {
  globalThis.fetch = realFetch;
  await worker?.close();
  if (!url) return;
  await m.queues.closeQueues();
  await m.redis.closeRedis();
  const keys = await admin!.keys(`${prefix}:*`);
  if (keys.length) await admin!.del(...keys);
  await admin!.quit();
  await m.mongoose.disconnect();
  await mongod.stop();
});

async function seed() {
  const tuition = await m.Tuition.create({ name: "Tuition A" });
  const teacher = await m.User.create({ email: "t@test.local", name: "Teacher", passwordHash: "x", role: "teacher", tuitionId: tuition._id, emailVerified: true });
  const batch = await m.Batch.create({ tuitionId: tuition._id, name: "11 JEE", track: "JEE", subjects: ["Physics"], teachers: [{ teacherId: teacher._id, subject: "Physics" }] });
  for (const key of ["s1", "s2"]) {
    const u = await m.User.create({ email: `${key}@test.local`, name: key, passwordHash: "x", role: "student", tuitionId: tuition._id, batchId: batch._id, program: "JEE", standard: "11th", emailVerified: true });
    tokens[key] = await m.auth.signToken(u);
    ids[key] = String(u._id);
  }
  tokens.teacher = await m.auth.signToken(teacher);
  Object.assign(ids, { tuition: String(tuition._id), batch: String(batch._id), teacher: String(teacher._id) });
}

/** A released test both students took, answering every question wrong. */
async function room(releasedAgo = 30 * MIN) {
  const doc = await m.TestRoom.create({
    tuitionId: ids.tuition, batchId: ids.batch, teacherId: ids.teacher, title: "Physics Test 3", subject: "Physics", standard: "11th",
    questions: QUESTIONS, marksPerQuestion: 4, negativeMarks: 1, durationMinutes: 60,
    opensAt: new Date(Date.now() - 3 * HOUR), closesAt: new Date(Date.now() - releasedAgo), resultsReleasedAt: new Date(Date.now() - releasedAgo / 2),
  });
  const test = (await m.TestRoom.findById(doc._id))!;
  for (const who of ["s1", "s2"]) {
    const r = m.marking.scoreAnswers(test.questions, new Map([[0, "B"], [1, "A"], [2, "A"], [3, "A"]]), 4, 1);
    const startedAt = new Date(Date.now() - 150 * MIN);
    await m.TestAttempt.create({
      tuitionId: ids.tuition, testId: doc._id, batchId: ids.batch, studentId: ids[who], startedAt, answers: r.answers, score: r.score, maxScore: r.maxScore,
      correctCount: r.correctCount, wrongCount: r.wrongCount, skippedCount: r.skippedCount, submittedAt: new Date(startedAt.getTime() + 600_000), timeTakenSeconds: 600,
    });
  }
  return String(doc._id);
}

function req(method: string, path: string, who: string, body?: unknown) {
  return new NextRequest(`${BASE}${path}`, { method, headers: { authorization: `Bearer ${tokens[who]}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function json(res: Response, status = 200): Promise<any> {
  const body = await res.json();
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(body)}`);
  return body;
}
const ask = (id: string, index: number, who: string, status = 200) => m.questionRoute.GET(req("GET", `/api/tests/${id}/questions/${index}/explanation`, who), { params: { id, index: String(index) } }).then((r) => json(r, status));
const poll = (jobId: string, who: string, status = 200) => m.jobsRoute.GET(req("GET", `/api/ai-learning/jobs/${jobId}`, who), { params: { id: jobId } }).then((r) => json(r, status));
const hide = (contentId: string, body: unknown) => m.hideRoute.POST(req("POST", `/api/ai-learning/content/${contentId}/hide`, "teacher", body), { params: { id: contentId } }).then((r) => json(r));

const connection = () => ({ url: url!, maxRetriesPerRequest: null as null });
const aiQueue = () => new Queue("ai", { connection: connection(), prefix: m.queues.queuePrefix() });

/** A worker for the ai queue, announced the way the real one is. `run: false` leaves jobs waiting. */
async function startWorker(run = true) {
  await worker?.close();
  worker = undefined;
  if (run) worker = new Worker("ai", m.registry.processorFor("ai"), { connection: connection(), prefix: m.queues.queuePrefix() });
  const note = { id: "test-worker", queues: ["ai", "tests"], heavyHeld: [], live: null, startedAt: new Date().toISOString(), at: new Date().toISOString() };
  await admin!.set(m.presence.presenceKey("test-worker"), JSON.stringify(note), "EX", 120);
  m.presence.forgetWorkers();
}
async function until(check: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}
/** A clean slate: no jobs, no stored explanations, no test insights. */
const clearQueue = async () => {
  const q = aiQueue();
  await q.obliterate({ force: true });
  await q.close();
  const db = m.mongoose.connection.db!;
  for (const name of [m.qq.QUESTIONS, "ai_topic_explanations", "ai_topic_index", m.insights.INSIGHTS, m.insights.INSIGHT_RUNS, "ai_teacher_notes"]) await db.collection(name).deleteMany({});
  await m.TestRoom.deleteMany({});
  await m.TestAttempt.deleteMany({});
};
const stateOf = async (id: string) => {
  const q = aiQueue();
  const state = await q.getJobState(id);
  await q.close();
  return state;
};

describe("Quest AI through a real queue and worker", { skip }, () => {
  test("two students asking for the same explanation share one job and both get the text", async () => {
    await clearQueue();
    await startWorker(false); // nothing runs yet: both ask while it waits
    const id = await room();
    calls = 0;
    reply = () => GOOD_MCQ("A", ["B", "C", "D"]);
    const first = await ask(id, 0, "s1", 202);
    const second = await ask(id, 0, "s2", 202);
    assert.equal(first.status, "preparing");
    assert.equal(second.jobId, first.jobId, "one job for both");
    const q = aiQueue();
    assert.equal((await q.getJobs(["waiting", "prioritized"])).filter((j) => j.id === first.jobId).length, 1);
    await q.close();
    await startWorker(true);
    await until(async () => (await poll(first.jobId, "s1")).status === "ready", "the explanation");
    assert.equal(calls, 1, "the model ran once");
    assert.equal((await poll(first.jobId, "s2")).status, "ready");
    assert.equal((await ask(id, 0, "s2")).status, "ready", "and from the store from now on");
    assert.equal(calls, 1);
  });

  test("a student who starts waiting moves the job to the front of the line", async () => {
    await clearQueue();
    await startWorker(false);
    const id = await room();
    const key = m.qq.questionKey(QUESTIONS[1] as any, "queue-test-model");
    await m.queue.queueQuestion(key, { testId: id, index: 1 }, m.queue.PRIORITY.background);
    const q = aiQueue();
    const priority = async () => (await q.getJob(key))!.priority;
    assert.equal(await priority(), m.queue.PRIORITY.background);
    await ask(id, 1, "s1", 202); // a student opens it
    assert.equal(await priority(), m.queue.PRIORITY.live);
    await q.close();
  });

  test("202, then polling, then ready", async () => {
    await clearQueue();
    await startWorker(false);
    const id = await room();
    reply = () => GOOD_MCQ("B", ["A", "C", "D"]);
    const waiting = await ask(id, 1, "s1", 202);
    assert.deepEqual([waiting.status, typeof waiting.jobId], ["preparing", "string"]);
    assert.equal((await poll(waiting.jobId, "s1")).status, "preparing");
    await startWorker(true);
    await until(async () => (await poll(waiting.jobId, "s1")).status === "ready", "the explanation");
    const done = await poll(waiting.jobId, "s1");
    assert.equal(done.explanation.generated, true);
    assert.equal(done.contentId, waiting.jobId);
  });

  test("a reply that fails its checks is tried twice, then the student is told it failed", async () => {
    await clearQueue();
    await startWorker(true);
    const id = await room();
    calls = 0;
    reply = () => GOOD_MCQ("C", ["A", "B", "D"]); // the key is B: refused by the answer-key check
    const waiting = await ask(id, 1, "s1", 202);
    const q = aiQueue();
    // The retry waits a minute in production: move it up.
    await until(async () => calls >= 1 && (await q.getJobState(waiting.jobId)) === "delayed", "the first try to fail");
    await (await q.getJob(waiting.jobId))!.promote();
    await until(async () => (await q.getJobState(waiting.jobId)) === "failed", "the second try to fail");
    await q.close();
    assert.equal(calls, 2, "two tries, no more");
    assert.equal((await poll(waiting.jobId, "s1")).status, "failed");
    const again = await ask(id, 1, "s1");
    assert.equal(again.status, "unavailable", "the student is pointed to the worked solution, not left waiting");
  });

  test("Q5: a hidden explanation opened at once makes the student wait, then read the new one", async () => {
    await clearQueue();
    await startWorker(true);
    const id = await room();
    reply = () => GOOD_MCQ("A", ["B", "C", "D"]);
    const first = await ask(id, 0, "s1", 202);
    await until(async () => (await ask(id, 0, "s1")).status === "ready", "the first text");
    await until(async () => (await stateOf(first.jobId)) === "completed", "the job to finish");
    // The teacher hides it; the new one will say something else.
    await startWorker(false);
    reply = () => GOOD_MCQ("A", ["B", "C", "D"]).replace("simple", "different");
    const out = await hide(first.jobId, { kind: "question", testId: id, index: 0 });
    assert.equal(out.requeued, true);
    // A student opens it before the new one is written: not "not found", but waiting for the same job.
    const waiting = await ask(id, 0, "s1", 202);
    assert.equal(waiting.jobId, first.jobId);
    assert.equal((await poll(waiting.jobId, "s1")).status, "preparing");
    await startWorker(true);
    await until(async () => (await poll(waiting.jobId, "s1").catch(() => ({ status: "x" }))).status === "ready", "the new text");
    assert.match((await poll(waiting.jobId, "s1")).explanation.sections.map((s: any) => s.text ?? s.body ?? JSON.stringify(s)).join(" "), /different/);
  });

  test("Q5: a finished job whose text is gone doesn't swallow the next request: it is made again", async () => {
    await clearQueue();
    await startWorker(true);
    const id = await room();
    calls = 0;
    reply = () => GOOD_MCQ("C", ["A", "B", "D"]).replace("C", "C"); // key is C for question 2
    const first = await ask(id, 2, "s1", 202);
    await until(async () => (await stateOf(first.jobId)) === "completed", "the job to finish");
    assert.equal(calls, 1);
    // The text is gone from the store (hidden elsewhere), but the finished job is still remembered for a day.
    await m.mongoose.connection.db!.collection(m.qq.QUESTIONS).deleteMany({});
    const again = await ask(id, 2, "s2", 202);
    assert.equal(again.jobId, first.jobId);
    await until(async () => (await ask(id, 2, "s2", 200).catch(() => ({ status: "x" }))).status === "ready", "the text to be made again");
    assert.equal(calls, 2, "made again, not ignored");
  });

  test("Q2: released while the AI was off, then on: the explanations are queued", async () => {
    await clearQueue();
    await startWorker(false);
    const id = await room();
    const model = process.env.AI_LEARNING_OLLAMA_MODEL;
    delete process.env.AI_LEARNING_OLLAMA_MODEL; // the AI is off at release
    try {
      await m.insights.computeTestInsights(id);
    } finally {
      process.env.AI_LEARNING_OLLAMA_MODEL = model;
    }
    const db = m.mongoose.connection.db!;
    const run = await db.collection(m.insights.INSIGHT_RUNS).findOne({ _id: id as never });
    assert.equal((run as any).ai, false);
    assert.equal(m.insights.needsRun(run as any, false), false, "with the AI still off there is nothing more to do");
    assert.equal(m.insights.needsRun(run as any, true), true, "once it is on, the test is prepared again");
    await m.insights.computeTestInsights(id);
    const q = aiQueue();
    const waiting = await q.getJobs(["waiting", "prioritized"]);
    await q.close();
    assert.ok(waiting.some((j) => j.name === "topic"), "weak topics queued");
    assert.ok(waiting.some((j) => j.name === "question"), "wrong answers queued");
    assert.equal(m.insights.needsRun((await db.collection(m.insights.INSIGHT_RUNS).findOne({ _id: id as never })) as any, true), false);
  });

  test("night-time generation takes the tested topics first and stops at its limit", async () => {
    await clearQueue();
    await startWorker(false);
    const db = m.mongoose.connection.db!;
    // A syllabus with evidence for a topic nobody was tested on.
    await db.collection("ai_syllabus_mappings").insertOne({ kind: "mapping", identity: `evidence:${JSON.stringify(["unversioned:JEE", "Physics", "11", "Units and Measurements", "Units", ""])}`, data: { layer: "topic-evidence", scope: "in-syllabus", questionCount: 99 } } as never);
    await room();
    const out = (await m.jobs.AI_HANDLERS.pregenerate()) as any;
    assert.equal(out.queued, 2, "stops at QUEST_AI_PREGEN_PER_NIGHT");
    const q = aiQueue();
    const jobs = (await q.getJobs(["waiting", "prioritized"])).map((j) => j.data.cell as string);
    await q.close();
    assert.equal(jobs.length, 2);
    assert.ok(jobs.every((cell) => /Motion in a Plane|Laws of Motion/.test(cell)), `tested topics first: ${jobs.join(" | ")}`);
  });
});
