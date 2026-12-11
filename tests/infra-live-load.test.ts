// Redis/BullMQ step 1: counting students in live tests (lib/infra/live-load.ts)
// and the worker's guard that holds heavy queues while they test
// (src/worker/guard.ts). Runs against a throwaway in-memory MongoDB; no Redis
// needed. Run with: npm test
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Worker } from "bullmq";
import { MongoMemoryServer } from "mongodb-memory-server";
import { Types } from "mongoose";

const MIN = 60_000;
let mongod: MongoMemoryServer;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    db: await import("@/lib/db"),
    live: await import("@/lib/infra/live-load"),
    guard: await import("@/worker/guard"),
    TestRoom: (await import("@/models/TestRoom")).default,
    TestAttempt: (await import("@/models/TestAttempt")).default,
    User: (await import("@/models/User")).default,
  };
}

const batchA = new Types.ObjectId();
const batchB = new Types.ObjectId();
const now = new Date();

async function room(fields: Record<string, unknown>) {
  const _id = new Types.ObjectId();
  await m.TestRoom.collection.insertOne({ _id, tuitionId: new Types.ObjectId(), batchId: batchA, teacherId: new Types.ObjectId(), title: "T", questions: [], durationMinutes: 60, manuallyEndedAt: null, ...fields });
  return _id;
}

async function attempts(testId: Types.ObjectId, n: number, fields: Record<string, unknown> = {}) {
  if (!n) return;
  await m.TestAttempt.collection.insertMany(
    Array.from({ length: n }, () => ({ testId, studentId: new Types.ObjectId(), tuitionId: new Types.ObjectId(), batchId: batchA, startedAt: new Date(now.getTime() - 10 * MIN), submittedAt: null, suspendedAt: null, individualDeadline: null, answers: [], ...fields }))
  );
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "infra_live_load";
  m = await load();
  await m.db.connectDB();

  // Open now: 3 running, 2 submitted, 1 paused for a violation, 1 past its time limit.
  const open = await room({ opensAt: new Date(now.getTime() - 30 * MIN), closesAt: new Date(now.getTime() + 60 * MIN) });
  await attempts(open, 3);
  await attempts(open, 2, { submittedAt: new Date() });
  await attempts(open, 1, { suspendedAt: new Date() });
  await attempts(open, 1, { startedAt: new Date(now.getTime() - 70 * MIN) });
  // Closed an hour ago: one student still running on an extension, one not.
  const closed = await room({ opensAt: new Date(now.getTime() - 3 * 60 * MIN), closesAt: new Date(now.getTime() - 60 * MIN) });
  await attempts(closed, 1, { individualDeadline: new Date(now.getTime() + 5 * MIN) });
  await attempts(closed, 1, { startedAt: new Date(now.getTime() - 100 * MIN) });
  // Ended by the teacher: counts for nothing.
  const ended = await room({ opensAt: new Date(now.getTime() - 30 * MIN), closesAt: new Date(now.getTime() + 60 * MIN), manuallyEndedAt: new Date() });
  await attempts(ended, 4);
  // Opening in 3 minutes for batch B (2 active students and 1 turned off); in 20 minutes for batch A.
  await room({ opensAt: new Date(now.getTime() + 3 * MIN), closesAt: new Date(now.getTime() + 90 * MIN), batchId: batchB });
  await room({ opensAt: new Date(now.getTime() + 20 * MIN), closesAt: new Date(now.getTime() + 90 * MIN) });
  // Opening in 2 minutes for a selected audience: 2 of its 3 roster students are allowed.
  await room({ opensAt: new Date(now.getTime() + 2 * MIN), closesAt: new Date(now.getTime() + 90 * MIN), roster: [{ studentId: new Types.ObjectId(), allowed: true }, { studentId: new Types.ObjectId(), allowed: true }, { studentId: new Types.ObjectId(), allowed: false }] });
  await m.User.collection.insertMany([
    { role: "student", active: true, batchId: batchB, email: "b1@x.test" },
    { role: "student", active: true, batchId: batchB, email: "b2@x.test" },
    { role: "student", active: false, batchId: batchB, email: "b3@x.test" },
    { role: "teacher", active: true, batchId: batchB, email: "t@x.test" },
  ]);
});

after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await mongod?.stop();
});

describe("liveLoad", () => {
  test("counts running attempts, and students of tests opening within the lead time", async () => {
    const load = await m.live.liveLoad(now, 5);
    assert.equal(load.studentsInProgress, 4, "3 running + 1 on an extension");
    assert.equal(load.studentsStartingSoon, 4, "2 active students of batch B + 2 allowed on the roster");
    assert.equal(load.openTests, 1);
    assert.equal(load.testsStartingSoon, 2);
  });

  test("a longer lead time takes in later tests", async () => {
    const load = await m.live.liveLoad(now, 30);
    assert.equal(load.testsStartingSoon, 3);
  });
});

describe("live test guard", () => {
  // Stands in for a BullMQ worker: records what the guard asks of it.
  function fakeWorker(name: string) {
    const calls: string[] = [];
    const worker = {
      name,
      run: async () => void calls.push("run"),
      pause: async () => void calls.push("pause"),
      resume: async () => void calls.push("resume"),
    };
    return { worker: worker as unknown as Worker, calls };
  }
  const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  test("holds heavy queues while enough students test, starts them when it is quiet, and never touches light ones", async () => {
    const pdf = fakeWorker("pdf");
    const mail = fakeWorker("mail");
    const workers = new Map([["pdf", pdf.worker], ["mail", mail.worker]] as const);
    const opts = { heavyQueues: ["pdf" as const], pauseAt: 8, leadMinutes: 5, checkSeconds: 0.05 };

    // 4 testing + 4 about to start = 8: held from the start, so the heavy worker never ran.
    const busy = m.guard.startLiveGuard(new Map(workers), opts);
    await settle(150);
    assert.equal(busy.holding(), true);
    assert.deepEqual(pdf.calls, []);
    busy.stop();

    // A higher limit: quiet, so it is started; then a rush of students holds it again.
    const guard = m.guard.startLiveGuard(new Map(workers), { ...opts, pauseAt: 50 });
    await settle(150);
    assert.equal(guard.holding(), false);
    assert.deepEqual(pdf.calls, ["run"]);
    const rush = await room({ opensAt: new Date(Date.now() - MIN), closesAt: new Date(Date.now() + 60 * MIN) });
    await attempts(rush, 60, { startedAt: new Date() });
    await settle(200);
    assert.equal(guard.holding(), true);
    assert.deepEqual(pdf.calls, ["run", "pause"]);
    // Everyone submits: running again.
    await m.TestAttempt.collection.updateMany({ testId: rush }, { $set: { submittedAt: new Date() } });
    await settle(200);
    assert.equal(guard.holding(), false);
    assert.deepEqual(pdf.calls, ["run", "pause", "resume"]);
    guard.stop();

    assert.deepEqual(mail.calls, [], "light queues are left to run on their own");
  });
});
