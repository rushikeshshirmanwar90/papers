// Redis/BullMQ plan, Phase 2d and the lock queue: exam requests that change
// nothing skip the room lock (EXAM_FASTPATH), and requests for one room in
// one process queue in memory instead of polling MongoDB for the lease.
// Standalone MongoDB, as in production, so the lock is the lease. The room's
// controlRevision goes up once per lock taken, which is how "no lock" is seen;
// so these run on the room lock (EXAM_STUDENT_LOCKS off). The student hold,
// which leaves controlRevision alone, is raced in exam-student-locks.test.ts.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { Types } from "mongoose";

const MIN = 60_000;
let mongod: MongoMemoryServer;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    visibility: await import("@/lib/attempt-visibility"),
    attempts: await import("@/lib/attempts"),
    control: await import("@/lib/attempt-control"),
    lock: await import("@/lib/test-lock"),
    TestRoom: (await import("@/models/TestRoom")).default,
    TestAttempt: (await import("@/models/TestAttempt")).default,
  };
}

const tuitionId = new Types.ObjectId();
const teacherId = new Types.ObjectId();
const QUESTIONS = [0, 1, 2].map((i) => ({ subject: "Physics", correctAnswer: "A", questionText: `Q${i}`, optionA: "1", optionB: "2", optionC: "3", optionD: "4", explanation: "" }));
const teacher = { role: "tuition", tuitionId: String(tuitionId), userId: String(teacherId), user: { _id: teacherId } } as never;

/** A running test and one student's attempt `startedAgo` ms in, already reporting visibility as client "client-aaaaaaaaaaaa", sequence 1. */
async function running({ durationMinutes = 60, startedAgo = MIN, closesIn = 60 * MIN } = {}) {
  const room = await m.TestRoom.create({
    tuitionId, batchId: new Types.ObjectId(), teacherId, title: "Fast path", subject: "Physics", questions: QUESTIONS,
    marksPerQuestion: 4, negativeMarks: 1, durationMinutes, opensAt: new Date(Date.now() - 2 * 60 * MIN), closesAt: new Date(Date.now() + closesIn),
  });
  const studentId = new Types.ObjectId();
  const startedAt = new Date(Date.now() - startedAgo);
  const attempt = await m.TestAttempt.create({
    tuitionId, testId: room._id, batchId: room.batchId, studentId, startedAt, maxScore: 12, versionedAnswers: true,
    answers: [{ index: 0, selected: "A", correct: null, version: 1 }],
    visibility: { clientId: "client-aaaaaaaaaaaa", sequence: 1, lastSeenAt: startedAt, retiredClients: [], interruption: null },
  });
  return { room, attempt, studentId };
}

let sequence = 1;
const beat = (extra: Record<string, unknown> = {}) => ({ clientId: "client-aaaaaaaaaaaa", sequence: ++sequence, resumeVersion: 0, visible: true, observedAt: new Date().toISOString(), interruptions: [], ...extra });
const locks = async (id: unknown) => ((await m.TestRoom.findById(id).lean<{ controlRevision?: number }>())?.controlRevision ?? 0);
const fresh = (id: unknown) => m.TestAttempt.findById(id).lean<{ submittedAt: Date | null; suspendedAt: Date | null; rev?: number; individualDeadline?: Date; visibility: { sequence: number; lastSeenAt: Date } }>();
const room = (id: unknown) => m.TestRoom.findById(id) as never;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "exam_fastpath_test";
  delete process.env.EXAM_STUDENT_LOCKS;
  m = await load();
  await (await import("@/lib/db")).connectDB();
});

afterEach(() => {
  delete process.env.EXAM_FASTPATH;
});

after(async () => {
  await (await import("mongoose")).default.disconnect();
  await mongod.stop();
});

describe("heartbeat fast path", () => {
  test("a plain heartbeat is recorded without the room lock and without a new revision", async () => {
    const { room: r, attempt, studentId } = await running();
    const before = await locks(r._id);
    sequence = 1;
    const out = await m.visibility.reportVisibility(await room(r._id), studentId, beat());
    assert.equal(await locks(r._id), before, "no lock taken");
    const saved = (await fresh(attempt._id))!;
    assert.equal(saved.visibility.sequence, 2);
    assert.ok(Date.now() - saved.visibility.lastSeenAt.getTime() < 2000);
    assert.equal(saved.rev ?? 0, attempt.rev ?? 0, "rev unchanged");
    assert.equal(String(out._id), String(attempt._id));
  });

  test("an old or repeated sequence, another client, an interruption or a hidden screen take the locked path", async () => {
    const { room: r, studentId } = await running();
    sequence = 1;
    const cases = [
      { sequence: 1 }, // repeated
      { clientId: "client-bbbbbbbbbbbb" }, // another device (it now holds the test: the first one is refused from here on)
      { clientId: "client-bbbbbbbbbbbb", interruptions: [{ id: "gone-123456789", reason: "focus-loss", startedAt: new Date(Date.now() - 3000).toISOString(), returnedAt: new Date().toISOString() }] },
      { clientId: "client-bbbbbbbbbbbb", visible: false, interruptions: [{ id: "gone-987654321", reason: "focus-loss", startedAt: new Date(Date.now() - 1000).toISOString() }] },
    ];
    for (const extra of cases) {
      const before = await locks(r._id);
      await m.visibility.reportVisibility(await room(r._id), studentId, beat(extra));
      assert.equal(await locks(r._id), before + 1, `locked for ${JSON.stringify(extra)}`);
    }
  });

  test("a heartbeat after the time is up scores the attempt (locked path)", async () => {
    const { room: r, attempt, studentId } = await running({ durationMinutes: 1, startedAgo: 2 * MIN });
    sequence = 1;
    const out = await m.visibility.reportVisibility(await room(r._id), studentId, beat());
    assert.ok(out.submittedAt, "submitted");
    assert.ok((await fresh(attempt._id))!.submittedAt);
  });

  test("past the test's closing, an extended student keeps the fast path", async () => {
    const { room: r, attempt, studentId } = await running({ closesIn: -1000 });
    await m.TestAttempt.updateOne({ _id: attempt._id }, { individualDeadline: new Date(Date.now() + 10 * MIN) });
    const before = await locks(r._id);
    sequence = 1;
    const out = await m.visibility.reportVisibility(await room(r._id), studentId, beat());
    assert.equal(out.submittedAt ?? null, null);
    assert.equal(await locks(r._id), before);
  });

  test("EXAM_FASTPATH=false: every heartbeat takes the lock, as before", async () => {
    process.env.EXAM_FASTPATH = "false";
    const { room: r, studentId } = await running();
    const before = await locks(r._id);
    sequence = 1;
    await m.visibility.reportVisibility(await room(r._id), studentId, beat());
    assert.equal(await locks(r._id), before + 1);
  });
});

describe("reading an attempt", () => {
  test("locks only when something is due", async () => {
    const { room: r, studentId } = await running();
    const session = { user: { _id: studentId } } as never;
    const before = await locks(r._id);
    const read = await m.attempts.currentAttempt(await room(r._id), session);
    assert.equal(read!.submittedAt ?? null, null);
    assert.equal(await locks(r._id), before, "nothing due: no lock");

    // A background interruption past the grace: due, so the lock pauses it.
    await m.TestAttempt.updateOne({ studentId }, { "visibility.interruption": { id: "away-123456789", reason: "app-background", startedAt: new Date(Date.now() - 15_000) } });
    const paused = await m.attempts.currentAttempt(await room(r._id), session);
    assert.ok(paused!.suspendedAt, "suspended");
    assert.equal(await locks(r._id), before + 1);
  });

  test("an expired attempt is scored on read", async () => {
    const { room: r, studentId } = await running({ durationMinutes: 1, startedAgo: 2 * MIN });
    const read = await m.attempts.currentAttempt(await room(r._id), { user: { _id: studentId } } as never);
    assert.ok(read!.submittedAt);
  });
});

describe("teacher actions racing a stream of heartbeats", () => {
  const stream = async (roomId: unknown, studentId: unknown, n = 30) => {
    const results = [];
    for (let i = 0; i < n; i++) {
      results.push(await m.visibility.reportVisibility(await room(roomId), studentId, beat()).catch((e: Error) => e));
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return results;
  };

  test("extend: the new deadline holds and the attempt keeps running", async () => {
    const { room: r, attempt, studentId } = await running({ durationMinutes: 30, startedAgo: 10 * MIN });
    sequence = 1;
    const beats = stream(r._id, studentId);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await m.control.controlAttempt(await room(r._id), teacher, { action: "extend", studentId: String(studentId), requestId: "extend-123456789012", minutes: 15 });
    const results = await beats;
    assert.ok(results.every((x) => !(x instanceof Error)), String(results.find((x) => x instanceof Error)));
    const saved = (await fresh(attempt._id))!;
    assert.ok(saved.individualDeadline && saved.individualDeadline.getTime() > Date.now() + 30 * MIN, "extended by 15 min");
    assert.equal(saved.submittedAt ?? null, null);
  });

  test("end test: the attempt is scored and later heartbeats can't reopen it", async () => {
    const { room: r, attempt, studentId } = await running();
    sequence = 1;
    const beats = stream(r._id, studentId);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await m.control.endTest(await room(r._id));
    const results = await beats;
    assert.ok(results.every((x) => !(x instanceof Error)), String(results.find((x) => x instanceof Error)));
    const saved = (await fresh(attempt._id))!;
    assert.ok(saved.submittedAt, "scored by End Test");
    const last = results[results.length - 1] as { submittedAt?: Date | null };
    assert.ok(last.submittedAt, "the last heartbeat saw it ended");
  });

  test("resume after a pause: old-version heartbeats are refused, new ones take the fast path", async () => {
    const { room: r, attempt, studentId } = await running();
    const suspendedAt = new Date();
    await m.TestAttempt.updateOne({ _id: attempt._id }, { suspendedAt, remainingMs: 20 * MIN, endedReason: "violation" });
    sequence = 1;
    const stale = m.visibility.reportVisibility(await room(r._id), studentId, beat());
    await m.control.controlAttempt(await room(r._id), teacher, { action: "resume", studentId: String(studentId), requestId: "resume-12345678901", suspendedAt: suspendedAt.toISOString() });
    await stale;
    const resumed = (await m.TestAttempt.findById(attempt._id))!;
    assert.equal(resumed.suspendedAt ?? null, null);
    const version = resumed.resumeVersion ?? 0;
    assert.ok(version > 0);
    // The app starts a new client after a resume; its first report is locked, the next ones are not.
    const first = { clientId: "client-cccccccccccc", sequence: 1, resumeVersion: version, visible: true, observedAt: new Date().toISOString(), interruptions: [] };
    await m.visibility.reportVisibility(await room(r._id), studentId, first);
    const before = await locks(r._id);
    await m.visibility.reportVisibility(await room(r._id), studentId, { ...first, sequence: 2, observedAt: new Date().toISOString() });
    assert.equal(await locks(r._id), before, "fast path after resume");
    assert.equal((await fresh(attempt._id))!.visibility.sequence, 2);
  });
});

describe("the room lock's queue in this process", () => {
  test("80 requests for one room run one at a time, in order, with no 503", async () => {
    const { room: r } = await running();
    let inside = 0;
    let most = 0;
    const order: number[] = [];
    await Promise.all(Array.from({ length: 80 }, (_, i) => m.lock.withTestLock(r, async () => {
      inside += 1;
      most = Math.max(most, inside);
      order.push(i);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inside -= 1;
    })));
    assert.equal(most, 1, "never two at once");
    assert.deepEqual(order, [...order].sort((a, b) => a - b), "first come, first served");
  });

  test("a request that waits too long gets a 503 and the queue keeps going", async () => {
    const { room: r } = await running();
    // Another process holds the lease for 11 s: the queue's first request polls past its 10 s.
    await m.TestRoom.collection.updateOne({ _id: r._id }, { $set: { lockedUntil: new Date(Date.now() + 11_000), lockToken: "elsewhere" } });
    const first = m.lock.withTestLock(r, async () => "first").catch((e: { status?: number }) => e.status);
    const second = m.lock.withTestLock(r, async () => "second").catch((e: { status?: number }) => e.status);
    assert.equal(await first, 503);
    assert.equal(await second, 503, "queued behind it, with the same 10 s limit");
    await m.TestRoom.collection.updateOne({ _id: r._id }, { $unset: { lockedUntil: "", lockToken: "" } });
    assert.equal(await m.lock.withTestLock(r, async () => "after"), "after");
  });
});
