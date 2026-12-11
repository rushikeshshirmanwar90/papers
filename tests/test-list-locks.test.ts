// Release decisions on the test list, test detail, status and results routes: undecided closed
// rooms are locked together in one transaction, each request decides a room once, and a room
// whose results are released for good carries a write-once marker so later requests read it
// instead of locking again. Results stay hidden while a peer's attempt is pending, including
// while that attempt's start or extension is still uncommitted.
// Counts come from Mongoose's debug hook (every collection call) and a wrapper around the
// connection's transaction() (every transaction, and every retried run of its callback).
// Runs the real route handlers against an in-memory MongoDB replica set.
// Run with: npm test
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, beforeEach, describe, test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { NextRequest } from "next/server";

const BASE = "http://localhost:3000";
const MIN = 60_000;
const HOUR = 60 * MIN;

let mongod: MongoMemoryReplSet;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  const [listRoute, detailRoute, statusRoute, resultsRoute, studentResultRoute, testAnalysisRoute, startRoute, submitRoute, auth, db, marking, completion, lock] = await Promise.all([
    import("@/app/api/tests/route"),
    import("@/app/api/tests/[id]/route"),
    import("@/app/api/tests/[id]/status/route"),
    import("@/app/api/tests/[id]/results/route"),
    import("@/app/api/tests/[id]/results/[studentId]/route"),
    import("@/app/api/analysis/test/[id]/route"),
    import("@/app/api/tests/[id]/start/route"),
    import("@/app/api/tests/[id]/submit/route"),
    import("@/lib/auth"),
    import("@/lib/db"),
    import("@/lib/marking"),
    import("@/lib/test-completion"),
    import("@/lib/test-lock"),
  ]);
  return {
    listRoute, detailRoute, statusRoute, resultsRoute, studentResultRoute, testAnalysisRoute, startRoute, submitRoute, auth, db, marking, completion, lock,
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    Batch: (await import("@/models/Batch")).default,
    TestRoom: (await import("@/models/TestRoom")).default,
    TestAttempt: (await import("@/models/TestAttempt")).default,
  };
}

// ---- counting -------------------------------------------------------------------------------
type Op = { collection: string; method: string; update?: unknown };
const ops: Op[] = [];
let transactions = 0;
let runs = 0;
let counting = false;
type Measured<T> = { result: T; ops: Op[]; lockWrites: number; roomWrites: number; transactions: number; retries: number };
async function measure<T>(run: () => Promise<T>): Promise<Measured<T>> {
  ops.length = 0;
  transactions = 0;
  runs = 0;
  counting = true;
  try {
    const result = await run();
    const seen = [...ops];
    return {
      result, ops: seen,
      // A room-lock write ($inc controlRevision) starts every lock transaction attempt.
      lockWrites: seen.filter((o) => o.collection === "testrooms" && /update/i.test(o.method) && JSON.stringify(o.update ?? {}).includes("controlRevision")).length,
      roomWrites: seen.filter((o) => o.collection === "testrooms" && /update|insert|delete|replace|bulk/i.test(o.method)).length,
      transactions,
      retries: runs - transactions,
    };
  } finally {
    counting = false;
  }
}
const report = (label: string, x: Measured<unknown>) =>
  console.log(`[counts] ${label}: ${x.ops.length} operations, ${x.lockWrites} lock writes, ${x.roomWrites} TestRoom writes, ${x.transactions} transactions, ${x.retries} retries`);

// ---- fixtures -------------------------------------------------------------------------------
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
const rooms: Record<string, string> = {};

const QUESTIONS = [
  { chapter: "Kinematics", topic: "Motion", correctAnswer: "A" },
  { chapter: "Kinematics", topic: "Motion", correctAnswer: "B" },
].map((q, i) => ({ subject: "Physics", ...q, questionText: `Question ${i}`, optionA: "1", optionB: "2", optionC: "3", optionD: "4", answerType: "MCQ", explanation: `Solution ${i}`, diagramUrls: [] }));

async function room(title: string, o: { opensAt?: Date; closesAt?: Date; manuallyEndedAt?: Date } = {}) {
  const doc = await m.TestRoom.create({
    tuitionId: ids.tuition, batchId: ids.batch, teacherId: ids.teacher, title, subject: "Physics",
    questions: QUESTIONS, marksPerQuestion: 4, negativeMarks: 1, durationMinutes: 60,
    opensAt: o.opensAt ?? new Date(Date.now() - 3 * HOUR), closesAt: o.closesAt ?? new Date(Date.now() - 30 * MIN),
    manuallyEndedAt: o.manuallyEndedAt ?? null,
  });
  return String(doc._id);
}
async function submitted(testId: string, who: string, given: Record<number, string>) {
  const test = (await m.TestRoom.findById(testId))!;
  const result = m.marking.scoreAnswers(test.questions, new Map(Object.entries(given).map(([k, v]) => [Number(k), v])), test.marksPerQuestion, test.negativeMarks);
  const submittedAt = new Date(Date.now() - 40 * MIN);
  return m.TestAttempt.create({
    tuitionId: ids.tuition, testId, batchId: ids.batch, studentId: ids[who], startedAt: new Date(submittedAt.getTime() - 10 * MIN),
    answers: result.answers, score: result.score, maxScore: result.maxScore, correctCount: result.correctCount,
    wrongCount: result.wrongCount, skippedCount: result.skippedCount, submittedAt, timeTakenSeconds: 600,
  });
}
/** Not submitted. extendedMin keeps it running past close; suspended pauses it; neither means its time is up. */
async function unfinished(testId: string, who: string, o: { extendedMin?: number; suspended?: boolean; startedAgoMin?: number } = {}) {
  return m.TestAttempt.create({
    tuitionId: ids.tuition, testId, batchId: ids.batch, studentId: ids[who], startedAt: new Date(Date.now() - (o.startedAgoMin ?? 100) * MIN),
    answers: [{ index: 0, selected: "A", correct: null, version: 1 }], maxScore: 8,
    ...(o.extendedMin ? { individualDeadline: new Date(Date.now() + o.extendedMin * MIN) } : {}),
    ...(o.suspended ? { suspendedAt: new Date(Date.now() - 5 * MIN), remainingMs: 10 * MIN, endedReason: "violation" } : {}),
  });
}
async function releasedRoom(title: string) {
  const id = await room(title);
  await submitted(id, "s1", { 0: "A", 1: "B" });
  await submitted(id, "s2", { 0: "B" });
  return id;
}
const revisions = async (...testIds: string[]) =>
  Object.fromEntries((await m.TestRoom.find({ _id: { $in: testIds } }).select("controlRevision").lean<{ _id: unknown; controlRevision?: number }[]>()).map((t) => [String(t._id), t.controlRevision ?? 0]));
const marker = async (id: string) => (await m.TestRoom.collection.findOne({ _id: new mongoose.Types.ObjectId(id) }))?.resultsReleasedAt ?? null;

function req(method: string, path: string, who: string, body?: unknown) {
  return new NextRequest(`${BASE}${path}`, { method, headers: { authorization: `Bearer ${tokens[who]}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
}
/* eslint-disable @typescript-eslint/no-explicit-any */
async function json(res: Response, status = 200): Promise<any> {
  const body = await res.json();
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(body)}`);
  return body;
}
const list = async (who: string) => json(await m.listRoute.GET(req("GET", "/api/tests", who), {} as never));
const detail = async (who: string, id: string) => json(await m.detailRoute.GET(req("GET", `/api/tests/${id}`, who), { params: { id } }));
const status = async (who: string, id: string) => json(await m.statusRoute.GET(req("GET", `/api/tests/${id}/status`, who), { params: { id } }));
const results = async (id: string, code = 200) => json(await m.resultsRoute.GET(req("GET", `/api/tests/${id}/results`, "teacher"), { params: { id } }), code);
const studentResult = async (id: string, who: string) => json(await m.studentResultRoute.GET(req("GET", `/api/tests/${id}/results/${ids[who]}`, "teacher"), { params: { id, studentId: ids[who] } }));
const testAnalysis = async (id: string) => json(await m.testAnalysisRoute.GET(req("GET", `/api/analysis/test/${id}`, "teacher"), { params: { id } }));
const listed = (body: any, id: string) => body.tests.find((t: any) => t.id === id);

before(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1, configSettings: { electionTimeoutMillis: 3000 } } });
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "test_list_locks";
  process.env.JWT_SECRET = "test-list-locks-jwt-secret-0123456789abcdef";
  mongoose.set("debug", (collection: string, method: string, ...args: unknown[]) => {
    if (process.env.TRACE_OPS) console.log("[op]", Date.now() % 100000, collection, method);
    if (counting) ops.push({ collection, method, update: /update/i.test(method) ? args[1] : undefined });
  });
  m = await load();
  await m.db.connectDB();
  // Every room lock (withTestLock, completionReleasedMany) runs through this connection's transaction().
  const connection = m.TestRoom.db;
  const transaction = connection.transaction.bind(connection);
  connection.transaction = ((fn: (session: mongoose.ClientSession) => Promise<unknown>, options?: unknown) => {
    if (counting) transactions++;
    return transaction(async (session: mongoose.ClientSession) => { if (counting) runs++; return fn(session); }, options as never);
  }) as typeof connection.transaction;
  await m.TestAttempt.init();
  await m.TestRoom.init();

  const tuition = await m.Tuition.create({ name: "Tuition A" });
  ids.tuition = String(tuition._id);
  const teacher = await m.User.create({ email: "teacher@test.local", name: "teacher", passwordHash: "x", role: "teacher", tuitionId: tuition._id, emailVerified: true });
  ids.teacher = String(teacher._id);
  const batch = await m.Batch.create({ tuitionId: tuition._id, name: "11 JEE", track: "JEE", subjects: ["Physics"], teachers: [{ teacherId: teacher._id, subject: "Physics" }] });
  ids.batch = String(batch._id);
  tokens.teacher = await m.auth.signToken(teacher);
  for (const key of ["s1", "s2"]) {
    const u = await m.User.create({ email: `${key}@test.local`, name: key, passwordHash: "x", role: "student", tuitionId: tuition._id, batchId: batch._id, track: "JEE", standard: "11th", emailVerified: true });
    tokens[key] = await m.auth.signToken((await m.User.findById(u._id))!);
    ids[key] = String(u._id);
  }

  for (let i = 0; i < 6; i++) rooms[`released${i}`] = await releasedRoom(`Released ${i}`);
  // s1 finished; s2 has an extension running past close.
  rooms.extended = await room("Extended");
  await submitted(rooms.extended, "s1", { 0: "A", 1: "B" });
  await unfinished(rooms.extended, "s2", { extendedMin: 30 });
  // s1 finished; s2 is paused for a violation awaiting the teacher.
  rooms.suspended = await room("Suspended");
  await submitted(rooms.suspended, "s1", { 0: "A", 1: "B" });
  await unfinished(rooms.suspended, "s2", { suspended: true });
  // s2 never submitted and its time is up: deciding the room scores it, then releases.
  rooms.lapsed = await room("Lapsed");
  await submitted(rooms.lapsed, "s1", { 0: "A", 1: "B" });
  await unfinished(rooms.lapsed, "s2");
  rooms.manual = await room("Ended early", { closesAt: new Date(Date.now() - 20 * MIN), manuallyEndedAt: new Date(Date.now() - 20 * MIN) });
  await submitted(rooms.manual, "s1", { 0: "A" });
  rooms.open = await room("Open", { closesAt: new Date(Date.now() + HOUR) });
  rooms.openPaused = await room("Open, one paused", { closesAt: new Date(Date.now() + HOUR) });
  await unfinished(rooms.openPaused, "s2", { suspended: true, startedAgoMin: 10 });
  rooms.scheduled = await room("Scheduled", { opensAt: new Date(Date.now() + HOUR), closesAt: new Date(Date.now() + 3 * HOUR) });
});

beforeEach((t) => { if (process.env.TRACE_OPS) console.log("[test]", t.name); });

after(async () => {
  mongoose.set("debug", false);
  await mongoose.disconnect();
  await mongod?.stop();
});

const RELEASED = () => [...Object.keys(rooms).filter((k) => k.startsWith("released")), "lapsed"].map((k) => rooms[k]);
const PENDING = () => ["extended", "suspended"].map((k) => rooms[k]);
const NOT_DECIDED = () => ["manual", "open", "openPaused", "scheduled"].map((k) => rooms[k]);

describe("GET /api/tests", () => {
  test("the first listing locks every undecided closed room in one transaction and marks the released ones", async () => {
    const before = await revisions(...RELEASED(), ...PENDING(), ...NOT_DECIDED());
    const first = await measure(() => list("teacher"));
    report(`teacher list, first (${first.result.tests.length} tests, none marked)`, first);
    const after = await revisions(...RELEASED(), ...PENDING(), ...NOT_DECIDED());
    assert.equal(first.lockWrites, 1, "one lock write covers every room decided");
    assert.equal(first.transactions, 1);
    assert.equal(first.retries, 0);
    for (const id of [...RELEASED(), ...PENDING()]) assert.equal(after[id] - before[id], 1, "each decided room is locked exactly once");
    for (const id of NOT_DECIDED()) assert.equal(after[id] - before[id], 0, "open, scheduled and manually ended rooms need no release decision");
    for (const id of RELEASED()) assert.ok(await marker(id), "released rooms are marked in the deciding transaction");
    for (const id of [...PENDING(), ...NOT_DECIDED()]) assert.equal(await marker(id), null, "rooms that are not released carry no marker");
  });

  test("later listings read the marker: only rooms still pending are locked again", async () => {
    const before = await revisions(...RELEASED(), ...PENDING());
    const again = await measure(() => list("teacher"));
    report("teacher list, steady state (2 rooms still pending)", again);
    const after = await revisions(...RELEASED(), ...PENDING());
    assert.equal(again.lockWrites, 1);
    assert.equal(again.roomWrites, 1, "the only room write is the lock on the pending rooms");
    for (const id of RELEASED()) assert.equal(after[id] - before[id], 0, "a marked room is not locked again");
    for (const id of PENDING()) assert.equal(after[id] - before[id], 1, "pending rooms are still decided under the lock");
    const student = await measure(() => list("s1"));
    report("student list, steady state (2 rooms still pending)", student);
    assert.equal(student.lockWrites, 1);
  });

  test("the number of operations does not grow with the number of closed tests", async () => {
    const small = await measure(() => list("teacher"));
    for (let i = 6; i < 16; i++) rooms[`released${i}`] = await releasedRoom(`Released ${i}`);
    const marking = await measure(() => list("teacher"));
    report("teacher list deciding 10 new closed tests", marking);
    assert.equal(marking.lockWrites, 1);
    assert.equal(marking.roomWrites, 2, "one lock write and one marker write, however many rooms are released");
    const large = await measure(() => list("teacher"));
    report(`teacher list, steady state, ${small.result.tests.length} then ${large.result.tests.length} tests`, large);
    assert.equal(large.ops.length, small.ops.length);
    const student = await measure(() => list("s1"));
    for (let i = 16; i < 21; i++) rooms[`released${i}`] = await releasedRoom(`Released ${i}`);
    await list("s1");
    const studentLarge = await measure(() => list("s1"));
    assert.equal(studentLarge.ops.length, student.ops.length);
  });

  test("with every closed room released, a listing writes nothing and opens no transaction", async () => {
    // Settle the two pending rooms: the extension ends and the teacher finalizes the paused attempt.
    await m.TestAttempt.updateOne({ testId: rooms.extended, studentId: ids.s2 }, { $set: { individualDeadline: new Date(Date.now() - MIN) } });
    await m.TestAttempt.updateOne({ testId: rooms.suspended, studentId: ids.s2 }, { $set: { submittedAt: new Date(), suspendedAt: null, score: 0 } });
    await list("teacher");
    const quiet = await measure(() => list("teacher"));
    report("teacher list, every closed room released", quiet);
    assert.equal(quiet.lockWrites, 0);
    assert.equal(quiet.roomWrites, 0);
    assert.equal(quiet.transactions, 0);
    const student = await measure(() => list("s1"));
    report("student list, every closed room released", student);
    assert.equal(student.roomWrites, 0);
    assert.equal(student.transactions, 0);
    assert.equal(listed(student.result, rooms.extended).mine.score, 8);
  });
});

describe("results stay hidden while a peer's attempt is pending", () => {
  test("extended and suspended peers keep the list, detail, status and results closed", async () => {
    const extended = await room("Pending extension");
    await submitted(extended, "s1", { 0: "A", 1: "B" });
    await unfinished(extended, "s2", { extendedMin: 30 });
    const paused = await room("Pending suspension");
    await submitted(paused, "s1", { 0: "A", 1: "B" });
    await unfinished(paused, "s2", { suspended: true });
    for (let round = 0; round < 2; round++) {
      const body = await list("s1");
      for (const id of [extended, paused]) {
        assert.equal(listed(body, id).status, "open");
        assert.equal(listed(body, id).averageScore, null);
        assert.equal(listed(body, id).mine.score, null);
      }
      const mine = await detail("s1", extended);
      assert.equal(mine.attempt.result.score, undefined);
      assert.equal(mine.questions[0].correctAnswer, undefined);
      const polled = await status("s1", paused);
      assert.equal(polled.attempt.result.score, undefined);
      assert.equal(polled.questions[0].correctAnswer, undefined);
      await results(paused, 409);
      assert.deepEqual((await detail("teacher", extended)).results, []);
    }
    assert.equal(await marker(extended), null);
    assert.equal(await marker(paused), null);
  });
});

describe("GET /api/tests/[id] and the other read routes", () => {
  test("a student's detail decides release once, then reads the marker", async () => {
    const id = await releasedRoom("Detail, student");
    const first = await measure(() => detail("s1", id));
    report("student detail, first (unmarked)", first);
    assert.equal(first.lockWrites, 1);
    assert.equal(first.result.attempt.result.score, 8);
    assert.equal(first.result.questions[0].correctAnswer, "A");
    assert.equal(first.result.test.status, "closed");
    const again = await measure(() => detail("s1", id));
    report("student detail, marked", again);
    assert.equal(again.lockWrites, 0);
    assert.equal(again.roomWrites, 0);
    assert.equal(again.transactions, 0);
    assert.equal(again.result.questions[0].correctAnswer, "A");
  });

  test("a teacher's detail decides release once, then reads the marker", async () => {
    const id = await releasedRoom("Detail, teacher");
    const first = await measure(() => detail("teacher", id));
    report("teacher detail, first (unmarked)", first);
    assert.equal(first.lockWrites, 1);
    assert.equal(first.result.results.length, 2);
    const again = await measure(() => detail("teacher", id));
    report("teacher detail, marked", again);
    assert.equal(again.roomWrites, 0);
    assert.equal(again.result.results.length, 2);
  });

  test("the status poll decides release once, then reads the marker", async () => {
    const id = await releasedRoom("Status");
    const first = await measure(() => status("s1", id));
    report("status, first (unmarked)", first);
    assert.equal(first.lockWrites, 1);
    assert.equal(first.result.questions[0].correctAnswer, "A");
    const again = await measure(() => status("s1", id));
    report("status, marked", again);
    assert.equal(again.roomWrites, 0);
  });

  test("the results, one-student result and test analysis routes decide release once", async () => {
    for (const [label, call] of [["results", (id: string) => results(id)], ["one student's result", (id: string) => studentResult(id, "s1")], ["test analysis", (id: string) => testAnalysis(id)]] as const) {
      const id = await releasedRoom(`Results ${label}`);
      const first = await measure(() => call(id));
      report(`${label}, first (unmarked)`, first);
      assert.equal(first.lockWrites, 1);
      const again = await measure(() => call(id));
      report(`${label}, marked`, again);
      assert.equal(again.roomWrites, 0);
    }
  });

  test("a manually ended test is released and marked", async () => {
    const body = await detail("s1", rooms.manual);
    assert.equal(body.test.status, "closed");
    assert.equal(body.questions[0].correctAnswer, "A");
    assert.ok(await marker(rooms.manual));
  });
});

describe("lifecycle with the marker", () => {
  test("ending a test early releases and marks it once the attempts are scored", async () => {
    const id = await room("Close now", { closesAt: new Date(Date.now() + HOUR) });
    await submitted(id, "s1", { 0: "A", 1: "B" });
    await unfinished(id, "s2", { startedAgoMin: 5 });
    const res = await m.detailRoute.PATCH(req("PATCH", `/api/tests/${id}`, "teacher", { closeNow: true }), { params: { id } });
    await json(res);
    const body = await detail("s1", id);
    assert.equal(body.questions[0].correctAnswer, "A");
    assert.ok(await marker(id));
    const peer = await m.TestAttempt.findOne({ testId: id, studentId: ids.s2 }).lean<{ submittedAt: Date | null }>();
    assert.ok(peer?.submittedAt, "the in-progress attempt was scored by the early end");
  });

  test("the last submission after close releases and marks the test", async () => {
    const id = await room("Last submission");
    await submitted(id, "s1", { 0: "A", 1: "B" });
    await unfinished(id, "s2", { extendedMin: 20, startedAgoMin: 30 });
    assert.equal(listed(await list("s1"), id).mine.score, null);
    const done = await json(await m.submitRoute.POST(req("POST", `/api/tests/${id}/submit`, "s2", { answers: [{ index: 0, selected: "A" }] }), { params: { id } }));
    assert.equal(done.attempt.result.score, 4);
    assert.equal(done.questions[0].correctAnswer, "A");
    assert.ok(await marker(id));
    assert.equal(listed(await list("s1"), id).mine.score, 8);
  });

  test("no attempt can start in a marked room, even if a server clock says it is still open", async () => {
    const late = await m.User.create({ email: "skew@test.local", name: "skew", passwordHash: "x", role: "student", tuitionId: ids.tuition, batchId: ids.batch, emailVerified: true });
    tokens.skew = await m.auth.signToken((await m.User.findById(late._id))!);
    // Two hours left and a one-hour limit: every check before the lock passes, so only the marker refuses.
    const id = await room("Clock skew", { closesAt: new Date(Date.now() + 2 * HOUR) });
    await m.TestRoom.updateOne({ _id: id }, { $set: { resultsReleasedAt: new Date() } });
    const refused = await json(await m.startRoute.POST(req("POST", `/api/tests/${id}/start`, "skew", {}), { params: { id } }), 400);
    assert.equal(refused.error, "This test has closed.");
    assert.equal(await m.TestAttempt.countDocuments({ testId: id }), 0);
  });

  test("rooms saved before the marker existed are decided under the lock, then marked", async () => {
    const legacy = new mongoose.Types.ObjectId();
    const now = Date.now();
    await m.TestRoom.collection.insertOne({
      _id: legacy, tuitionId: new mongoose.Types.ObjectId(ids.tuition), batchId: new mongoose.Types.ObjectId(ids.batch), teacherId: new mongoose.Types.ObjectId(ids.teacher),
      title: "Legacy", subject: "Physics", questions: QUESTIONS, marksPerQuestion: 4, negativeMarks: 1, durationMinutes: 60,
      opensAt: new Date(now - 3 * HOUR), closesAt: new Date(now - 30 * MIN), createdAt: new Date(now - 4 * HOUR), updatedAt: new Date(now - 4 * HOUR),
    });
    await submitted(String(legacy), "s1", { 0: "A", 1: "B" });
    const first = await measure(() => detail("s1", String(legacy)));
    assert.equal(first.lockWrites, 1);
    assert.equal(first.result.questions[0].correctAnswer, "A");
    assert.ok(await marker(String(legacy)));
    const again = await measure(() => detail("s1", String(legacy)));
    assert.equal(again.lockWrites, 0);
  });

  test("repeated release checks in one request share one decision", async () => {
    const id = await releasedRoom("Shared decision");
    const decisions = new Map<string, Promise<boolean>>();
    const once = await measure(() => Promise.all([
      m.completion.releaseDecision({ _id: id }, decisions),
      m.completion.releasedOnly([{ _id: id }], decisions),
      m.completion.releaseDecision({ _id: id }, decisions),
    ]));
    assert.equal(once.lockWrites, 1);
    assert.equal(once.result[0], true);
  });
});

describe("an uncommitted attempt write serializes with the release decision", () => {
  /** Holds the room lock with an attempt written but not committed, as startAttempt or an extension does mid-transaction. */
  function hold(testId: string, write: (session: mongoose.ClientSession) => Promise<unknown>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    const done = m.lock.withTestLock({ _id: new mongoose.Types.ObjectId(testId) }, async (_fresh, session) => {
      await write(session);
      locked();
      await gate;
    });
    return { ready, release, done };
  }
  const settled = <T>(p: Promise<T>) => { const s = { done: false, value: undefined as T | undefined }; p.then((v) => { s.done = true; s.value = v; }, () => { s.done = true; }); return s; };

  test("the list waits for an in-flight start and scores that attempt before releasing", { timeout: 60_000 }, async () => {
    const id = await releasedRoom("Late start");
    const late = await m.User.create({ email: "late@test.local", name: "late", passwordHash: "x", role: "student", tuitionId: ids.tuition, batchId: ids.batch, emailVerified: true });
    // The start passed its close check just before closing, so its deadline is the closing time.
    const held = hold(id, (session) => m.TestAttempt.create([{ tuitionId: ids.tuition, testId: id, batchId: ids.batch, studentId: late._id, startedAt: new Date(Date.now() - 31 * MIN), answers: [], maxScore: 8 }], { session }));
    await held.ready;
    const listing = measure(() => list("teacher"));
    try {
      const state = settled(listing);
      await sleep(300);
      assert.equal(state.done, false, "the list cannot decide while the room's uncommitted write is held");
      assert.equal(await marker(id), null);
    } finally {
      held.release();
      await held.done;
    }
    const contended = await listing;
    report("teacher list contending with an in-flight start (retries depend on backoff timing)", contended);
    assert.equal(listed(contended.result, id).status, "closed");
    const scored = await m.TestAttempt.findOne({ testId: id, studentId: late._id }).lean<{ submittedAt: Date | null }>();
    assert.ok(scored?.submittedAt, "the decision saw the committed attempt and scored it before releasing");
    assert.ok(await marker(id));
  });

  test("an in-flight extension keeps the room pending and unmarked", { timeout: 60_000 }, async () => {
    const id = await room("Late extension");
    await submitted(id, "s2", { 0: "A", 1: "B" });
    // s1's time is up; the teacher's extension is mid-transaction when the list asks.
    const attempt = await unfinished(id, "s1", { startedAgoMin: 100 });
    const held = hold(id, (session) => m.TestAttempt.updateOne({ _id: attempt._id }, { $set: { individualDeadline: new Date(Date.now() + 20 * MIN) } }, { session }));
    await held.ready;
    const listing = list("teacher");
    const single = m.completion.completionReleased({ _id: id });
    try {
      const [listState, singleState] = [settled(listing), settled(single)];
      await sleep(300);
      assert.equal(listState.done, false);
      assert.equal(singleState.done, false);
    } finally {
      held.release();
      await held.done;
    }
    assert.equal(listed(await listing, id).pendingResolution, true);
    assert.equal(await single, false);
    assert.equal(await marker(id), null, "a room with a running extension is never marked");
    const peer = await detail("s2", id);
    assert.equal(peer.questions[0].correctAnswer, undefined, "answers stay hidden while the extension runs");
  });
});
