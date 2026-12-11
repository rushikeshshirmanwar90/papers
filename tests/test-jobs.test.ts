// Redis/BullMQ step 3: the XP queue and the scheduled test jobs (close,
// deadline, remind, sweep in lib/test-jobs.ts), run by real workers against a
// real Redis and a standalone MongoDB, the production setup, where the room
// lock is a lease. Skipped without TEST_REDIS_URL (e.g.
// `docker run --rm -p 6390:6379 redis:7.4-alpine` then
// TEST_REDIS_URL=redis://127.0.0.1:6390).
// Run with: TEST_REDIS_URL=redis://127.0.0.1:6390 npx tsx --test tests/test-jobs.test.ts
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Worker } from "bullmq";
import Redis from "ioredis";
import { MongoMemoryServer } from "mongodb-memory-server";
import { Types } from "mongoose";

const url = process.env.TEST_REDIS_URL;
const skip = url ? false : "set TEST_REDIS_URL to run against a real Redis";
const prefix = `quest-test-${process.pid}-${Date.now()}`;
const MIN = 60_000;
const HOUR = 60 * MIN;

let mongod: MongoMemoryServer | undefined;
let admin: Redis;
let m: Awaited<ReturnType<typeof load>>;
const workers: Worker[] = [];

async function load() {
  return {
    queues: await import("@/lib/infra/queues"),
    redis: await import("@/lib/infra/redis"),
    presence: await import("@/lib/infra/presence"),
    registry: await import("@/worker/registry"),
    jobs: await import("@/lib/test-jobs"),
    rules: await import("@/lib/engagement/rules"),
    completion: await import("@/lib/test-completion"),
    db: await import("@/lib/db"),
    TestRoom: (await import("@/models/TestRoom")).default,
    TestAttempt: (await import("@/models/TestAttempt")).default,
    XpEvent: (await import("@/models/XpEvent")).default,
  };
}

const ids = { tuition: new Types.ObjectId(), batch: new Types.ObjectId(), teacher: new Types.ObjectId() };
const QUESTIONS = [0, 1, 2].map((i) => ({ subject: "Physics", chapter: "Kinematics", topic: "Motion", correctAnswer: "A", questionText: `Q${i}`, optionA: "1", optionB: "2", optionC: "3", optionD: "4", answerType: "MCQ", explanation: "", diagramUrls: [] }));

/** A test open from `opensIn` to `closesIn` ms from now (negative: in the past). */
const room = (opensIn: number, closesIn: number, durationMinutes = 60) =>
  m.TestRoom.create({
    tuitionId: ids.tuition, batchId: ids.batch, teacherId: ids.teacher, title: "Scheduled", subject: "Physics",
    questions: QUESTIONS, marksPerQuestion: 4, negativeMarks: 1, durationMinutes,
    opensAt: new Date(Date.now() + opensIn), closesAt: new Date(Date.now() + closesIn),
  });

/** An attempt not submitted yet, started `startedAgo` ms ago, optionally with its own deadline. */
const attempt = (testId: unknown, startedAgo: number, individualDeadline?: Date) =>
  m.TestAttempt.create({
    tuitionId: ids.tuition, testId, batchId: ids.batch, studentId: new Types.ObjectId(), startedAt: new Date(Date.now() - startedAgo),
    answers: [{ index: 0, selected: "A", correct: null, version: 1 }], maxScore: 12, ...(individualDeadline ? { individualDeadline } : {}),
  });

async function until(check: () => Promise<boolean>, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail("timed out waiting");
}

/** The job's hash in Redis, or null; `runAt` is when it is due. */
async function job(id: string) {
  const raw = await admin.hgetall(`${m.queues.queuePrefix()}:tests:${id}`);
  if (!raw.name) return null;
  return { name: raw.name, runAt: Number(raw.timestamp) + Number(raw.delay ?? 0) };
}

const submitted = async (id: unknown) => !!(await m.TestAttempt.findById(id).select("submittedAt").lean<{ submittedAt?: Date | null }>())?.submittedAt;
const released = async (id: unknown) => !!(await m.TestRoom.findById(id).select("resultsReleasedAt").lean<{ resultsReleasedAt?: Date | null }>())?.resultsReleasedAt;
const xpFor = (testId: unknown) => m.XpEvent.countDocuments({ "meta.testId": String(testId) });

async function announce(queues: string[]) {
  const note = { id: "test-worker", queues, heavyHeld: [], live: null, startedAt: new Date().toISOString(), at: new Date().toISOString() };
  await admin.set(m.presence.presenceKey("test-worker"), JSON.stringify(note), "EX", 60);
  m.presence.forgetWorkers();
}

before(async () => {
  if (!url) return;
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "test_jobs_test";
  process.env.JWT_SECRET = "test-secret-at-least-32-chars-long!!";
  for (const name of Object.keys(process.env)) if (name.startsWith("REDIS_") || name === "QUEUES_DISABLED" || name.startsWith("TEST_REMINDERS")) delete process.env[name];
  process.env.REDIS_URL = url;
  process.env.REDIS_PREFIX = prefix;
  admin = new Redis(url);
  m = await load();
  await m.db.connectDB();
  const opts = { connection: { url, maxRetriesPerRequest: null }, prefix: m.queues.queuePrefix() };
  workers.push(new Worker("tests", m.registry.processorFor("tests"), opts), new Worker("xp", m.registry.processorFor("xp"), opts));
  await announce(["tests", "xp"]);
});

after(async () => {
  if (!url) return;
  await Promise.all(workers.map((w) => w.close()));
  await m.queues.closeQueues();
  await m.redis.closeRedis();
  const keys = await admin.keys(`${prefix}:*`);
  if (keys.length) await admin.del(...keys);
  await admin.quit();
  await (await import("mongoose")).default.disconnect();
  await mongod?.stop();
});

describe("XP queue", { skip }, () => {
  test("a results release gives each student their XP once, in the worker", async () => {
    const t = await room(-3 * HOUR, -30 * MIN);
    const a = await attempt(t._id, 2 * HOUR); // time up: scored by the release
    const b = await attempt(t._id, 2 * HOUR);
    assert.equal(await m.completion.completionReleased(t), true);
    assert.ok((await submitted(a._id)) && (await submitted(b._id)));
    await until(async () => (await xpFor(t._id)) === 2);
    // The same awards again (a retry, or End Test racing the release): nothing more.
    const finished = await m.TestAttempt.find({ testId: t._id });
    await m.rules.testEngagements(finished);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(await xpFor(t._id), 2);
  });

  test("with no worker running XP, it is given in the request", async () => {
    await admin.del(m.presence.presenceKey("test-worker"));
    m.presence.forgetWorkers();
    try {
      const t = await room(-3 * HOUR, -30 * MIN);
      const a = await attempt(t._id, 2 * HOUR);
      const now = new Date();
      await m.rules.testEngagements([{ testId: t._id, studentId: a.studentId, tuitionId: ids.tuition, startedAt: a.startedAt, submittedAt: now }]);
      assert.equal(await xpFor(t._id), 1, "awarded before testEngagements returned");
    } finally {
      await announce(["tests", "xp"]);
    }
  });
});

describe("scheduled test jobs", { skip }, () => {
  test("an attempt whose time is up is submitted by its deadline job, and its XP follows", async () => {
    const t = await room(-HOUR, HOUR, 1);
    const a = await attempt(t._id, 2 * MIN); // a 1-minute test started 2 minutes ago
    await m.jobs.scheduleDeadline(t, a);
    await until(() => submitted(a._id));
    await until(async () => (await xpFor(t._id)) === 1);
  });

  test("a deadline extended after its job was set: the job waits for the new deadline", async () => {
    const t = await room(-HOUR, HOUR, 1);
    const a = await attempt(t._id, 2 * MIN, new Date(Date.now() + 1500));
    // Due now by the old deadline, as if the extension had not replaced the job.
    await m.queues.enqueue("tests", "deadline", { testId: String(t._id), attemptId: String(a._id) }, { jobId: `deadline-${a._id}` });
    await until(async () => ((await job(`deadline-${a._id}`))?.runAt ?? 0) > Date.now(), 5000);
    assert.equal(await submitted(a._id), false, "not before the extended deadline");
    await until(() => submitted(a._id));
  });

  test("a test closes and releases its results at closesAt, with nobody asking", async () => {
    const t = await room(-HOUR, 1000);
    const a = await attempt(t._id, 2 * HOUR); // its time ran out, the test hasn't closed yet
    await m.jobs.scheduleTest(t);
    assert.ok((await job(`close-${t._id}`))!.runAt >= t.closesAt.getTime(), "due at closesAt");
    await until(() => released(t._id));
    assert.ok(await submitted(a._id));
  });

  test("an extension keeps a closed test open; the close job looks again at the extended deadline", async () => {
    const t = await room(-3 * HOUR, -MIN);
    const a = await attempt(t._id, 2 * HOUR, new Date(Date.now() + 1500));
    await m.queues.enqueue("tests", "close", { testId: String(t._id) }, { jobId: `close-${t._id}` });
    await until(async () => ((await job(`close-${t._id}`))?.runAt ?? 0) > Date.now(), 5000);
    assert.equal(await released(t._id), false, "not while the extension runs");
    await until(() => released(t._id));
    assert.ok(await submitted(a._id));
  });

  test("rescheduling replaces the close job; cancelling removes it", async () => {
    const t = await room(2 * HOUR, 3 * HOUR);
    await m.jobs.scheduleTest(t);
    const first = (await job(`close-${t._id}`))!.runAt;
    t.closesAt = new Date(t.closesAt.getTime() + HOUR);
    await m.jobs.scheduleTest(t);
    assert.ok(Math.abs((await job(`close-${t._id}`))!.runAt - first - HOUR) < 1000, "one job, at the new time");
    await m.jobs.testCancelled(t._id);
    assert.equal(await job(`close-${t._id}`), null);
  });

  test("reminders are scheduled only with TEST_REMINDERS=true", async () => {
    const t = await room(2 * HOUR, 3 * HOUR);
    await m.jobs.scheduleTest(t);
    assert.equal(await job(`remind-${t._id}`), null);
    process.env.TEST_REMINDERS = "true";
    try {
      await m.jobs.scheduleTest(t);
      assert.ok(Math.abs((await job(`remind-${t._id}`))!.runAt - (t.opensAt.getTime() - 10 * MIN)) < 1000);
      await m.jobs.testEnded(t);
      assert.equal(await job(`remind-${t._id}`), null, "an ended test sends no reminder");
    } finally {
      delete process.env.TEST_REMINDERS;
      await m.jobs.testCancelled(t._id);
    }
  });

  test("the sweep finds what was never scheduled: a closed test's release and a running attempt's deadline", async () => {
    const closed = await room(-3 * HOUR, -MIN);
    const left = await attempt(closed._id, 2 * HOUR);
    const open = await room(-HOUR, HOUR, 1);
    const running = await attempt(open._id, 2 * MIN);
    const out = await m.jobs.TEST_HANDLERS.sweep();
    assert.ok(out.closed >= 1 && out.upcoming >= 1);
    await until(() => released(closed._id));
    assert.ok(await submitted(left._id));
    await until(() => submitted(running._id));
  });
});
