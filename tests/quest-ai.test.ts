// Quest AI after a test (Phases 1–6): topic insights in two views, mistake explanations checked
// against the answer key, teacher notes from counts only, the release job, feedback and hiding.
// Runs the real route handlers against a throwaway in-memory MongoDB; the model is a fake fetch.
// Run with: npm test
import assert from "node:assert/strict";
import { after, before, describe, mock, test } from "node:test";
import { Job, Queue } from "bullmq";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { NextRequest } from "next/server";

const BASE = "http://localhost:3000";
const MIN = 60_000;
const HOUR = 60 * MIN;

let mongod: MongoMemoryReplSet;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  const [insightsRoute, questionRoute, feedbackRoute, hideRoute, jobsRoute, auth, db, marking, insights, questions, notes, quality] = await Promise.all([
    import("@/app/api/tests/[id]/insights/route"),
    import("@/app/api/tests/[id]/questions/[index]/explanation/route"),
    import("@/app/api/ai-learning/feedback/route"),
    import("@/app/api/ai-learning/content/[id]/hide/route"),
    import("@/app/api/ai-learning/jobs/[id]/route"),
    import("@/lib/auth"),
    import("@/lib/db"),
    import("@/lib/marking"),
    import("@/lib/quest-ai/test-insights"),
    import("@/lib/quest-ai/question-explain"),
    import("@/lib/quest-ai/teacher-notes"),
    import("@/lib/quest-ai/quality"),
  ]);
  return {
    insightsRoute, questionRoute, feedbackRoute, hideRoute, jobsRoute, auth, db, marking, insights, questions, notes, quality,
    mongoose: (await import("mongoose")).default,
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    Batch: (await import("@/models/Batch")).default,
    TestRoom: (await import("@/models/TestRoom")).default,
    TestAttempt: (await import("@/models/TestAttempt")).default,
  };
}

const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};

// Q0, Q1 Projectile motion (A, B) · Q2, Q3 Newton's laws (C, D) · Q4, Q5 Units (A, A) · Q6 numerical 9.8 (Units).
const QUESTIONS = [
  { chapter: "Motion in a Plane", topic: "Projectile Motion", correctAnswer: "A" },
  { chapter: "Motion in a Plane", topic: "Projectile Motion", correctAnswer: "B" },
  { chapter: "Laws of Motion", topic: "Newton's Laws", correctAnswer: "C" },
  { chapter: "Laws of Motion", topic: "Newton's Laws", correctAnswer: "D" },
  { chapter: "Units and Measurements", topic: "Units", correctAnswer: "A" },
  { chapter: "Units and Measurements", topic: "Units", correctAnswer: "A" },
  { chapter: "Units and Measurements", topic: "Units", correctAnswer: "9.8", answerType: "Numerical" },
].map((q, i) => ({
  subject: "Physics", standard: "11th", chapter: q.chapter, topic: q.topic,
  questionText: `Question ${i} about ${q.topic}`, optionA: "one", optionB: "two", optionC: "three", optionD: "four",
  answerType: q.answerType ?? "MCQ", correctAnswer: q.correctAnswer, explanation: `Worked solution ${i}`, diagramUrls: [],
}));

async function seed() {
  const { Tuition, User, Batch, auth } = m;
  const tuition = await Tuition.create({ name: "Tuition A" });
  const other = await Tuition.create({ name: "Tuition B" });
  const teacher = await User.create({ email: "t@test.local", name: "Teacher", passwordHash: "x", role: "teacher", tuitionId: tuition._id, emailVerified: true });
  const otherTeacher = await User.create({ email: "o@test.local", name: "Other", passwordHash: "x", role: "teacher", tuitionId: other._id, emailVerified: true });
  const batch = await Batch.create({ tuitionId: tuition._id, name: "11 JEE", track: "JEE", subjects: ["Physics"], teachers: [{ teacherId: teacher._id, subject: "Physics" }] });
  for (const key of ["s1", "s2", "s3", "s4"]) {
    const u = await User.create({ email: `${key}@test.local`, name: key, passwordHash: "x", role: "student", tuitionId: tuition._id, batchId: batch._id, program: "JEE", standard: "11th", emailVerified: true });
    tokens[key] = await auth.signToken(u);
    ids[key] = String(u._id);
  }
  tokens.teacher = await auth.signToken(teacher);
  tokens.other = await auth.signToken(otherTeacher);
  ids.tuition = String(tuition._id);
  ids.batch = String(batch._id);
  ids.teacher = String(teacher._id);
}

async function room(closed = true) {
  const doc = await m.TestRoom.create({
    tuitionId: ids.tuition, batchId: ids.batch, teacherId: ids.teacher, title: "Physics Test 3", subject: "Physics", standard: "11th",
    questions: QUESTIONS, marksPerQuestion: 4, negativeMarks: 1, durationMinutes: 60,
    opensAt: new Date(Date.now() - 3 * HOUR), closesAt: new Date(Date.now() + (closed ? -30 * MIN : 30 * MIN)),
  });
  return String(doc._id);
}

async function attempt(testId: string, who: string, given: Record<number, string | null>) {
  const test = (await m.TestRoom.findById(testId))!;
  const r = m.marking.scoreAnswers(test.questions, new Map(Object.entries(given).map(([k, v]) => [Number(k), v])), 4, 1);
  const startedAt = new Date(Date.now() - 150 * MIN);
  return m.TestAttempt.create({
    tuitionId: ids.tuition, testId, batchId: ids.batch, studentId: ids[who], startedAt, answers: r.answers, score: r.score, maxScore: r.maxScore,
    correctCount: r.correctCount, wrongCount: r.wrongCount, skippedCount: r.skippedCount, submittedAt: new Date(startedAt.getTime() + 600_000), timeTakenSeconds: 600,
  });
}

function req(method: string, path: string, who?: string, body?: unknown) {
  return new NextRequest(`${BASE}${path}`, { method, headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
}
/* eslint-disable @typescript-eslint/no-explicit-any */
async function json(res: Response, status = 200): Promise<any> {
  const body = await res.json();
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(body)}`);
  return body;
}
const insights = (id: string, who: string, status = 200) => m.insightsRoute.GET(req("GET", `/api/tests/${id}/insights`, who), { params: { id } }).then((r) => json(r, status));
const explanation = (id: string, index: number, who: string, status = 200) => m.questionRoute.GET(req("GET", `/api/tests/${id}/questions/${index}/explanation`, who), { params: { id, index: String(index) } }).then((r) => json(r, status));

/** A fake Ollama: answers every prompt with `reply(prompt)` and records the prompts. */
const prompts: string[] = [];
let reply: (prompt: string) => string = () => "";
const realFetch = globalThis.fetch;
const fakeOllama = (async (url: URL | string, init?: RequestInit) => {
  if (!String(url).includes("/api/generate")) return realFetch(url, init);
  const prompt = JSON.parse(String(init?.body)).prompt as string;
  prompts.push(prompt);
  return new Response(JSON.stringify({ response: reply(prompt), done_reason: "stop" }), { status: 200 });
}) as typeof fetch;

const GOOD_MCQ = (key: string, wrong: string[]) =>
  [`## Correct answer`, `Option ${key} is correct. The **key idea** is simple.`, `## Solution`, `1. Read the **question**.`, `2. Apply the **rule**.`, `## Why the other options are wrong`, ...wrong.map((l) => `- **Option ${l}**: A **sign** mistake leads here.`), `## Avoid the trap`, `Check the **units** first.`].join("\n");

before(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1, configSettings: { electionTimeoutMillis: 3000 } } });
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "quest_ai";
  process.env.JWT_SECRET = "quest-ai-test-jwt-secret-0123456789abcdef";
  delete process.env.REDIS_URL;
  delete process.env.REDIS_QUEUE_URL;
  delete process.env.REDIS_CACHE_URL;
  m = await load();
  await m.db.connectDB();
  await m.TestAttempt.init();
  await seed();
  globalThis.fetch = fakeOllama;
});

after(async () => {
  globalThis.fetch = realFetch;
  await m.mongoose.disconnect();
  await mongod?.stop();
});

describe("topic insights (Phase 1)", () => {
  test("a student's topics in both views, weakest first, with the questions they got wrong", async () => {
    delete process.env.AI_LEARNING_OLLAMA_MODEL;
    const id = await room();
    // s1: Projectile 0/2 (weak), Newton 1/2 (getting there), Units 3/3 (strong).
    await attempt(id, "s1", { 0: "B", 1: "A", 2: "C", 3: "A", 4: "A", 5: "A", 6: "9.8" });
    const body = await insights(id, "s1");
    assert.equal(body.ai, "off");
    assert.deepEqual(body.topics.map((t: any) => [t.label, t.thisTest.level, t.thisTest.correct, t.thisTest.asked]), [
      ["Projectile Motion", "weak", 0, 2],
      ["Newton's Laws", "getting-there", 1, 2],
      ["Units", "strong", 3, 3],
    ]);
    const weak = body.topics[0];
    assert.equal(weak.line, "Weak in this test");
    assert.deepEqual([weak.explainLevel, weak.mode, weak.action], ["Foundation", "simpler", "study"]);
    assert.deepEqual(weak.wrong, [0, 1]);
    assert.equal(weak.cell, JSON.stringify(["unversioned:JEE", "Physics", "11", "Motion in a Plane", "Projectile Motion", ""]));
    assert.equal(weak.explanation.status, "off");
    assert.deepEqual(body.counts, { weak: 1, "getting-there": 1, strong: 1, "not-enough": 0 });
  });

  test("a topic skipped entirely is weak, not attempted; before release and for another student nothing is shown", async () => {
    const open = await room(false);
    await attempt(open, "s2", { 0: "A" });
    await insights(open, "s2", 409);
    const id = await room();
    await attempt(id, "s2", { 0: "A", 1: "B", 4: "A", 5: "A", 6: "9.8" });
    const body = await insights(id, "s2");
    const newton = body.topics.find((t: any) => t.topic === "Newton's Laws");
    assert.deepEqual([newton.thisTest.level, newton.thisTest.notAttempted, newton.thisTest.accuracy], ["weak", true, null]);
    await insights(id, "s3", 404); // s3 didn't take it
    await insights(id, "other", 404); // another tuition's teacher
  });

  test("the teacher sees the class's topics with how many are weak and the option counts, never a name", async () => {
    const id = await room();
    await attempt(id, "s1", { 0: "B", 1: "A", 2: "C", 3: "D" });
    await attempt(id, "s2", { 0: "B", 1: "C", 2: "C", 3: "D" });
    await attempt(id, "s3", { 0: "C", 1: "A", 2: "C", 3: "A" });
    const body = await insights(id, "teacher");
    assert.equal(body.students, 3);
    const projectile = body.topics.find((t: any) => t.topic === "Projectile Motion");
    assert.deepEqual([projectile.level, projectile.weakStudents], ["weak", 3]);
    assert.deepEqual(projectile.questions.map((q: any) => q.chosen), [{ A: 0, B: 2, C: 1, D: 0 }, { A: 2, B: 0, C: 1, D: 0 }]);
    assert.doesNotMatch(JSON.stringify(body), /s1|s2|s3/);
  });

  test("Overall comes from every released test, and decides the explanation level once it is known", () => {
    const test = { questions: QUESTIONS, marksPerQuestion: 4, negativeMarks: 1, durationMinutes: 60, closesAt: new Date(), standard: "11th" } as any;
    const answers = [{ index: 0, selected: "B", correct: false }, { index: 1, selected: "A", correct: false }];
    const overall = [{ subject: "Physics", chapter: "Motion in a Plane", topic: "Projectile Motion", answered: 12, correct: 6, accuracy: 50, level: "average", asked: 12, questions: 8, sessions: 3, shown: 50, questLevel: "getting-there" }] as any;
    const t = m.insights.buildStudentTopics(test, { answers } as any, overall, "JEE").find((x: any) => x.topic === "Projectile Motion")!;
    assert.equal(t.line, "Weak in this test · Getting there overall");
    assert.equal(t.explainLevel, "Developing");
    // A NEET student gets the NEET syllabus id; a program without AI Learning gets none.
    assert.match(m.insights.buildStudentTopics(test, { answers } as any, [], "NEET")[0].cell!, /unversioned:NEET/);
    assert.equal(m.insights.buildStudentTopics(test, { answers } as any, [], "MHT_CET_PCM")[0].cell, null);
  });
});

describe("mistake explanations (Phase 3)", () => {
  test("checks: the answer key must win, every wrong option is explained, numericals state the key", async () => {
    const { checkQuestionReply } = m.questions;
    const { parseExplanation } = await import("@/lib/ai-learning/explanation-format");
    const q = QUESTIONS[1] as any; // key B
    const ok = checkQuestionReply(q, parseExplanation(GOOD_MCQ("B", ["A", "C", "D"])));
    assert.equal(ok.ok, true);
    assert.deepEqual(Object.keys((ok as any).byOption).sort(), ["A", "C", "D"]);
    assert.match((checkQuestionReply(q, parseExplanation(GOOD_MCQ("C", ["A", "B", "D"]))) as any).reason, /names option C as correct, the key is B/);
    assert.match((checkQuestionReply(q, parseExplanation(GOOD_MCQ("B", ["A", "C"]))) as any).reason, /no explanation for option D/);
    const numerical = QUESTIONS[6] as any;
    const reply = (v: string) => parseExplanation(`## Correct answer\nThe answer is ${v}. Use **g**.\n## Solution\n1. Take $g$.\n## Avoid the trap\nUnits.`);
    assert.equal(checkQuestionReply(numerical, reply("9.8")).ok, true);
    assert.equal(checkQuestionReply(numerical, reply("10")).ok, false);
  });

  test("every question of the evaluation set has a key the checks can hold the model to", async () => {
    const { readFileSync } = await import("node:fs");
    const set = JSON.parse(readFileSync("data/quest-ai/eval-set.json", "utf8"));
    assert.equal(set.topics.length + set.questions.length, 30);
    const { parseExplanation } = await import("@/lib/ai-learning/explanation-format");
    for (const q of set.questions) {
      assert.ok(m.questions.explainable(q), q.id);
      const letter = m.questions.keyLetter(q);
      const good = letter
        ? GOOD_MCQ(letter, ["A", "B", "C", "D"].filter((l) => l !== letter && q[`option${l}`]))
        : `## Correct answer\nThe answer is ${q.correctAnswer}.\n## Solution\n1. Solve it.`;
      assert.equal(m.questions.checkQuestionReply(q, parseExplanation(good)).ok, true, q.id);
    }
  });

  test("the prompt holds the question, its key and worked solution, and nothing about any student", () => {
    const prompt = m.questions.buildQuestionPrompt({ ...(QUESTIONS[1] as any), sourceId: "secret-source" });
    assert.match(prompt, /option B/);
    assert.match(prompt, /Worked solution 1/);
    assert.match(prompt, /\*\*Option A\*\*/);
    assert.doesNotMatch(prompt, /secret-source|s1@|Teacher/);
  });

  test("with no worker it is made in the request, checked, stored once, and the student's option comes first", async () => {
    process.env.AI_LEARNING_OLLAMA_MODEL = "fake-model";
    const id = await room();
    await attempt(id, "s4", { 0: "C", 1: "A" });
    prompts.length = 0;
    reply = () => GOOD_MCQ("A", ["B", "C", "D"]);
    const first = await explanation(id, 0, "s4");
    assert.equal(first.status, "ready");
    assert.equal(first.chosen, "C");
    assert.match(first.chosenWhy, /sign/);
    assert.equal(first.explanation.grounded, true);
    assert.equal(prompts.length, 1);
    // Stored: the teacher, and the next student, get it without the model.
    const again = await explanation(id, 0, "teacher");
    assert.equal(again.contentId, first.contentId);
    assert.equal(prompts.length, 1);
  });

  test("stored explanations never count against a student's limits, however often they open them", async () => {
    process.env.AI_LEARNING_OLLAMA_MODEL = "fake-model";
    const id = await room();
    await attempt(id, "s1", { 0: "C" });
    reply = () => GOOD_MCQ("A", ["B", "C", "D"]);
    assert.equal((await explanation(id, 0, "s1")).status, "ready"); // made: one generation
    prompts.length = 0;
    for (let i = 0; i < 25; i++) assert.equal((await explanation(id, 0, "s1")).status, "ready"); // more than a day's cap and a minute's
    assert.equal(prompts.length, 0, "the model was not asked again");
  });

  test("a reply that contradicts the answer key is never shown", async () => {
    const id = await room();
    await attempt(id, "s4", { 2: "A" });
    reply = () => GOOD_MCQ("A", ["B", "C", "D"]); // the key of Q2 is C
    const body = await explanation(id, 2, "s4");
    assert.equal(body.status, "unavailable");
    assert.equal(await m.mongoose.connection.db!.collection(m.questions.QUESTIONS).countDocuments({ correctAnswer: "C" }), 0);
  });
});

describe("teacher notes, feedback and hiding (Phases 5–6)", () => {
  test("notes are built from counts only and kept per test and topic", async () => {
    const db = m.mongoose.connection.db!;
    const counts = [{ questionText: "Q", options: { A: "1", B: "2" }, correctAnswer: "A", chosen: { A: 2, B: 18 }, skipped: 1 }];
    const prompt = m.notes.buildNotesPrompt({ subject: "Physics", chapter: "Motion in a Plane", topic: "Projectile Motion" }, 21, 10, counts);
    assert.match(prompt, /"B":18/);
    reply = () => "## Likely misconceptions\n- Q1, option B, 18 students: mixes up **range** and **height**.\n## Re-teaching plan\n1. Draw the **path**.\n## Quick check\nWhat is the range? 10 m.";
    const notes = await m.notes.generateTeacherNotes(db, "t1", { subject: "Physics", chapter: "Motion in a Plane", topic: "Projectile Motion" }, 21, 10, counts);
    assert.equal(notes.sections[0].kind, "mistakes");
    assert.equal((await m.notes.findTeacherNotes(db, notes.id))!.id, notes.id);
  });

  test("helpful votes are one per person, and a hidden question explanation is never served again", async () => {
    const id = await room();
    await attempt(id, "s3", { 0: "B" });
    reply = () => GOOD_MCQ("A", ["B", "C", "D"]);
    const shown = await explanation(id, 0, "s3");
    const vote = (helpful: boolean) => m.feedbackRoute.POST(req("POST", "/api/ai-learning/feedback", "s3", { contentId: shown.contentId, kind: "question", helpful, reason: helpful ? null : "confusing" }), undefined);
    await json(await vote(true));
    await json(await vote(false));
    const db = m.mongoose.connection.db!;
    assert.equal(await db.collection(m.quality.FEEDBACK).countDocuments({ contentId: shown.contentId }), 1);
    // Students can't hide; a teacher can, and the next read makes a new one.
    await json(await m.hideRoute.POST(req("POST", `/api/ai-learning/content/${shown.contentId}/hide`, "s3", { kind: "question" }), { params: { id: shown.contentId } }), 403);
    await json(await m.hideRoute.POST(req("POST", `/api/ai-learning/content/${shown.contentId}/hide`, "teacher", { kind: "question", reason: "wrong sign" }), { params: { id: shown.contentId } }));
    prompts.length = 0;
    const remade = await explanation(id, 0, "s3");
    assert.equal(remade.status, "ready");
    assert.equal(prompts.length, 1);
    const report = await m.quality.qualityReport(db);
    assert.equal(report.hidden, 1);
    assert.equal(report.byKind.question.votes, 1);
  });

  test("a job id that names nothing is not found", async () => {
    await json(await m.jobsRoute.GET(req("GET", "/api/ai-learning/jobs/abc", "s1"), { params: { id: "abc" } }), 404);
    await json(await m.jobsRoute.GET(req("GET", `/api/ai-learning/jobs/${"a".repeat(64)}`, "s1"), { params: { id: "a".repeat(64) } }), 404);
  });
});

/**
 * The ai and tests queues without a Redis: BullMQ's Queue and Job are stood in for by a map that keeps
 * finished jobs, as the real one does (an id that is still there swallows a new add), and one live worker.
 */
async function withQueue(work: (jobs: Map<string, { name: string; data: any; state: string }>) => Promise<void>) {
  const { infra } = await import("@/lib/infra/config");
  const { queueRedis, closeRedis } = await import("@/lib/infra/redis");
  const { forgetWorkers } = await import("@/lib/infra/presence");
  const { closeQueues } = await import("@/lib/infra/queues");
  const before = { enabled: infra.queues.enabled, url: infra.redis.queueUrl };
  Object.assign(infra.queues, { enabled: true });
  Object.assign(infra.redis, { queueUrl: "redis://127.0.0.1:1" });
  const jobs = new Map<string, { name: string; data: any; state: string }>();
  const client = queueRedis()!;
  Object.defineProperty(client, "status", { configurable: true, get: () => "ready", set: () => undefined });
  mock.method(client, "scan", async () => ["0", ["w"]]);
  mock.method(client, "mget", async () => [JSON.stringify({ queues: ["ai", "tests"] })]);
  mock.method(client as any, "sendCommand", async () => null);
  mock.method(client, "disconnect", () => undefined);
  mock.method(client, "quit", async () => "OK");
  mock.method(Queue.prototype, "add", async (name: string, data: any, opts: any) => {
    if (!jobs.has(opts.jobId)) jobs.set(opts.jobId, { name, data, state: "waiting" });
    return { id: opts.jobId } as any;
  });
  mock.method(Queue.prototype, "getJobState", async (id: string) => (jobs.get(id)?.state ?? "unknown") as any);
  mock.method(Queue.prototype, "remove", async (id: string) => Number(jobs.delete(id)));
  mock.method(Queue.prototype, "getJobs", async () => []);
  mock.method(Queue.prototype, "getActiveCount", async () => 0);
  mock.method(Queue.prototype, "close", async () => undefined);
  mock.method(Job, "fromId", async (_q: unknown, id: string) => {
    const job = jobs.get(id);
    return job ? ({ ...job, id, opts: {}, getState: async () => job.state, changePriority: async () => undefined } as any) : undefined;
  });
  forgetWorkers();
  try {
    await work(jobs);
  } finally {
    await closeQueues();
    await closeRedis().catch(() => undefined);
    mock.restoreAll();
    Object.assign(infra.queues, { enabled: before.enabled });
    Object.assign(infra.redis, { queueUrl: before.url });
    forgetWorkers();
  }
}

describe("preparing a test's explanations in the background", () => {
  const doc = (id: string, who: string) => m.mongoose.connection.db!.collection(m.insights.INSIGHTS).findOne({ _id: `${id}-${ids[who]}` as never });
  const release = (id: string, at = new Date()) => m.TestRoom.updateOne({ _id: id }, { $set: { resultsReleasedAt: at } });

  test("which tests still need preparing", () => {
    const { needsRun } = m.insights;
    assert.equal(needsRun(null, false), true);
    assert.equal(needsRun({ _id: "t", ai: false, queued: 0 }, true), true, "prepared while the AI was off: again once it is on");
    assert.equal(needsRun({ _id: "t", ai: false, queued: 0 }, false), false, "still off: nothing to do");
    assert.equal(needsRun({ _id: "t", ai: true, queued: 0 }, true), false, "everything was stored already");
    assert.equal(needsRun({ _id: "t", queued: 5 }, true), false, "from before `ai` was kept");
    assert.equal(needsRun({ _id: "t", queued: 0 }, true), true);
  });

  test("a test released while the AI was off is prepared once it is on, and only then says so", async () => {
    process.env.TEST_RESULTS_PUSH = "true";
    const id = await room();
    await attempt(id, "s1", { 0: "B", 1: "A", 2: "C", 3: "D", 4: "A", 5: "A", 6: "9.8" });
    await release(id);
    process.env.AI_LEARNING_OLLAMA_MODEL = "background-model";
    await m.insights.computeTestInsights(id); // no queue yet
    const off = await insights(id, "s1");
    assert.equal(off.topics[0].explanation.status, "on-request");
    assert.equal(off.willNotify, false);

    await withQueue(async (jobs) => {
      // The student opens the result: the preparation is added again.
      const first = await insights(id, "s1");
      assert.equal(jobs.get(`insights-${id}`)?.name, "insights");
      assert.equal(first.topics[0].explanation.status, "preparing");
      assert.equal(first.willNotify, false, "nothing promised before it is known");
      jobs.delete(`insights-${id}`); // the tests queue forgets finished jobs
      await m.insights.computeTestInsights(id);
      assert.deepEqual([...jobs.values()].map((j) => j.name).sort(), ["question", "question", "topic"]);
      const now = await insights(id, "s1");
      assert.equal(jobs.has(`insights-${id}`), false, "prepared: not added again");
      assert.equal(now.topics[0].explanation.status, "preparing");
      assert.equal(now.willNotify, true);

      // One question is refused for good, the rest are made: the student is told, and the failed one isn't "preparing" for ever.
      const pending: string[] = (await doc(id, "s1"))!.pending;
      assert.equal(pending.length, 3);
      const [failed, ...made] = pending;
      await m.insights.contentFailed(m.mongoose.connection.db!, [failed]);
      assert.equal((await doc(id, "s1"))!.notifiedAt, null);
      await m.insights.contentReady(m.mongoose.connection.db!, made);
      assert.ok((await doc(id, "s1"))!.notifiedAt);
      const done = await insights(id, "s1");
      assert.equal(done.willNotify, false);
      assert.equal(done.topics[0].explanation.status, "on-request");
    });
  });

  test("with notifications off, or a test released weeks ago, none is promised", async () => {
    for (const [push, at] of [["", new Date()], ["true", new Date(Date.now() - 20 * 24 * HOUR)]] as const) {
      process.env.TEST_RESULTS_PUSH = push;
      const id = await room();
      await attempt(id, "s2", { 0: "B", 1: "A" });
      await release(id, at);
      await withQueue(async () => {
        await m.insights.computeTestInsights(id);
        const body = await insights(id, "s2");
        assert.equal(body.topics.find((t: any) => t.topic === "Projectile Motion").explanation.status, "preparing");
        assert.equal(body.willNotify, false);
      });
    }
  });

  test("Q2: preparing is shown for a day at most; after that the student can ask again", async () => {
    process.env.TEST_RESULTS_PUSH = "true";
    const id = await room();
    await attempt(id, "s3", { 0: "B", 1: "A" });
    await release(id);
    await withQueue(async () => {
      await m.insights.computeTestInsights(id);
      const status = async () => (await insights(id, "s3")).topics.find((t: any) => t.topic === "Projectile Motion").explanation.status;
      assert.equal(await status(), "preparing");
      // Its jobs failed or were lost a day ago: nothing is on its way any more.
      await m.mongoose.connection.db!.collection(m.insights.INSIGHT_RUNS).updateOne({ _id: id as never }, { $set: { at: new Date(Date.now() - 25 * HOUR) } });
      assert.equal(await status(), "on-request");
    });
  });

  test("a job stops students waiting only when its last try fails; nothing made is never announced", async () => {
    process.env.TEST_RESULTS_PUSH = "true";
    const { AI_HANDLERS } = await import("@/lib/quest-ai/jobs");
    const id = await room();
    await attempt(id, "s3", { 2: "A", 3: "D" });
    await release(id);
    await withQueue(async () => void (await m.insights.computeTestInsights(id)));
    const key = m.questions.questionKey((await m.TestRoom.findById(id).lean())!.questions[2] as any);
    reply = () => GOOD_MCQ("A", ["B", "C", "D"]); // the key is C
    const run = (attemptsMade: number) => AI_HANDLERS.question({ testId: id, index: 2 }, { attemptsMade, opts: { attempts: 2 } });
    await assert.rejects(run(0), /refused/);
    assert.ok((await doc(id, "s3"))!.pending.includes(key), "another try is coming");
    await assert.rejects(run(1), /refused/);
    const rest: string[] = (await doc(id, "s3"))!.pending;
    assert.ok(!rest.includes(key));
    await m.insights.contentFailed(m.mongoose.connection.db!, rest);
    const end = (await doc(id, "s3"))!;
    assert.deepEqual([end.pending, end.notifiedAt], [[], null]);
  });

  test("an older test prepared later doesn't become the latest one in the study plan", async () => {
    const db = m.mongoose.connection.db!;
    await db.collection(m.insights.INSIGHTS).deleteMany({ studentId: new m.mongoose.Types.ObjectId(ids.s4) });
    const [newer, older] = [await room(), await room()];
    for (const id of [newer, older]) await attempt(id, "s4", { 0: "B", 1: "A" });
    await release(newer);
    await release(older, new Date(Date.now() - 72 * HOUR));
    await m.insights.computeTestInsights(newer);
    await m.insights.computeTestInsights(older);
    assert.equal((await m.insights.latestTestFocus(db, ids.s4))!.testId, newer);
  });

  test("a hidden explanation's remake takes its place in the queue, under the same id", async () => {
    const id = await room();
    reply = () => GOOD_MCQ("A", ["B", "C", "D"]);
    const shown = await explanation(id, 0, "teacher");
    assert.equal(shown.status, "ready");
    await withQueue(async (jobs) => {
      jobs.set(shown.contentId, { name: "question", data: {}, state: "completed" }); // the job that made it, still remembered
      const out = await json(await m.hideRoute.POST(req("POST", `/api/ai-learning/content/${shown.contentId}/hide`, "teacher", { kind: "question", testId: id, index: 0 }), { params: { id: shown.contentId } }));
      assert.equal(out.requeued, true);
      assert.deepEqual([jobs.get(shown.contentId)!.state, jobs.get(shown.contentId)!.data.force], ["waiting", true]);
      // Whoever opens it meanwhile waits for that job.
      const waiting = await explanation(id, 0, "teacher", 202);
      assert.deepEqual([waiting.status, waiting.jobId], ["preparing", shown.contentId]);
    });
  });
});

describe("the teacher reads what students read", () => {
  const cell = JSON.stringify(["unversioned:JEE", "Physics", "11", "Motion in a Plane", "Projectile Motion", ""]);
  const contentId = "c".repeat(64);

  test("the explanations students were given are listed on the class's topics with how many, open, and can be hidden", async () => {
    process.env.AI_LEARNING_OLLAMA_MODEL = "teacher-view-model";
    const db = m.mongoose.connection.db!;
    const { EXPLANATIONS, recordTopicIndex } = await import("@/lib/ai-learning/explanation-store");
    const { PROMPT_VERSION } = await import("@/lib/ai-learning/explain");
    const id = await room();
    for (const who of ["s1", "s2", "s3"]) await attempt(id, who, { 0: "B", 1: "A", 2: "C", 3: "D" });
    await m.TestRoom.updateOne({ _id: id }, { $set: { resultsReleasedAt: new Date() } });
    await m.insights.computeTestInsights(id); // each student's snapshot says which explanation they are given
    const listed = async (who = "teacher") => (await insights(id, who)).topics.find((t: any) => t.topic === "Projectile Motion").studentExplanations;
    // Not written yet: listed with how many students wait for it, no text to open.
    const [waiting, ...rest] = await listed();
    assert.deepEqual([waiting.level, waiting.mode, waiting.students, waiting.status, rest.length], ["Foundation", "simpler", 3, "on-request", 0]);
    assert.equal(waiting.contentId, undefined);
    await db.collection(EXPLANATIONS).insertOne({ _id: contentId as never, value: { mode: "simpler", text: "A ball moves in a curve.", sections: [], notice: "AI", generated: true, grounded: false }, mode: "simpler", level: null, cell, hiddenAt: null });
    await recordTopicIndex(db, { cell, level: "Foundation", mode: "simpler", model: "teacher-view-model", promptVersion: PROMPT_VERSION, contentId });
    const [item] = await listed();
    assert.deepEqual([item.status, item.students, item.contentId, item.jobId], ["ready", 3, contentId, waiting.jobId]);
    const open = await json(await m.jobsRoute.GET(req("GET", `/api/ai-learning/jobs/${item.jobId}`, "teacher"), { params: { id: item.jobId } }));
    assert.equal(open.explanation.text, "A ball moves in a curve.");
    assert.doesNotMatch(JSON.stringify(await listed()), /s1|s2|s3/, "no student is named");
    await json(await m.hideRoute.POST(req("POST", `/api/ai-learning/content/${contentId}/hide`, "teacher", { kind: "topic" }), { params: { id: contentId } }));
    assert.equal((await listed())[0].status, "on-request", "hidden: nothing to open");
    // A student's own view never lists them.
    assert.doesNotMatch(JSON.stringify((await insights(id, "s1")).topics), /studentExplanations/);
  });

  test("a teacher can hide 20 explanations a day, then must wait", async () => {
    const db = m.mongoose.connection.db!;
    const { EXPLANATIONS } = await import("@/lib/ai-learning/explanation-store");
    await db.collection(m.quality.HIDDEN_LOG).deleteMany({});
    const docs = Array.from({ length: 21 }, (_, i) => ({ _id: `${String(i).padStart(2, "0")}${"d".repeat(62)}` as never, value: { mode: "simpler", text: "x", sections: [], notice: "AI", generated: true, grounded: false }, mode: "simpler", level: null, cell: null, hiddenAt: null }));
    await db.collection(EXPLANATIONS).insertMany(docs);
    for (const d of docs.slice(0, 20)) await json(await m.hideRoute.POST(req("POST", `/api/ai-learning/content/${d._id}/hide`, "teacher", { kind: "topic" }), { params: { id: String(d._id) } }));
    const over = await m.hideRoute.POST(req("POST", `/api/ai-learning/content/${docs[20]._id}/hide`, "teacher", { kind: "topic" }), { params: { id: String(docs[20]._id) } });
    assert.equal(over.status, 429);
    assert.match((await over.json()).error, /20/);
    assert.equal((await db.collection(EXPLANATIONS).findOne({ _id: docs[20]._id }))!.hiddenAt, null, "the 21st stays");
  });
});
