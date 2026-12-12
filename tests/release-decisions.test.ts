// Result-release decisions on read paths: the student home and the profile analyses lock each
// relevant room once per request, never rooms nobody in the response attempted, and still hide
// a test while a peer's attempt is pending. Runs the real route handlers against an in-memory
// MongoDB replica set (the room lock is a transaction), and again on a standalone server, where
// rooms are held by leases instead (release-decisions-standalone.test.ts).
// Run with: npm test
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryReplSet, MongoMemoryServer } from "mongodb-memory-server";
import { NextRequest } from "next/server";

const BASE = "http://localhost:3000";
const MIN = 60_000;
const HOUR = 60 * MIN;

let mongod: MongoMemoryReplSet | MongoMemoryServer;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  const [overviewRoute, studentAnalysisRoute, batchAnalysisRoute, auth, db, marking, completion] = await Promise.all([
    import("@/app/api/student/overview/route"),
    import("@/app/api/analysis/student/[id]/route"),
    import("@/app/api/analysis/batch/[id]/route"),
    import("@/lib/auth"),
    import("@/lib/db"),
    import("@/lib/marking"),
    import("@/lib/test-completion"),
  ]);
  return {
    overviewRoute,
    studentAnalysisRoute,
    batchAnalysisRoute,
    auth,
    db,
    marking,
    completion,
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    Batch: (await import("@/models/Batch")).default,
    TestRoom: (await import("@/models/TestRoom")).default,
    TestAttempt: (await import("@/models/TestAttempt")).default,
  };
}

const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};

const QUESTIONS = [
  { chapter: "Kinematics", topic: "Motion", correctAnswer: "A" },
  { chapter: "Kinematics", topic: "Motion", correctAnswer: "B" },
  { chapter: "Kinematics", topic: "Motion", correctAnswer: "C" },
].map((q, i) => ({ subject: "Physics", ...q, questionText: `Question ${i}`, optionA: "1", optionB: "2", optionC: "3", optionD: "4", answerType: "MCQ", explanation: `Solution ${i}`, diagramUrls: [] }));

async function room(title: string, closedAgoMin = 30) {
  const doc = await m.TestRoom.create({
    tuitionId: ids.tuition, batchId: ids.batch, teacherId: ids.teacher, title, subject: "Physics",
    questions: QUESTIONS, marksPerQuestion: 4, negativeMarks: 1, durationMinutes: 60,
    opensAt: new Date(Date.now() - 3 * HOUR), closesAt: new Date(Date.now() - closedAgoMin * MIN),
  });
  return String(doc._id);
}

/** A finished attempt stored as finalize() would, submitted `submittedAgoMin` ago. */
async function submitted(testId: string, who: string, given: Record<number, string>, submittedAgoMin: number) {
  const test = (await m.TestRoom.findById(testId))!;
  const result = m.marking.scoreAnswers(test.questions, new Map(Object.entries(given).map(([k, v]) => [Number(k), v])), test.marksPerQuestion, test.negativeMarks);
  const submittedAt = new Date(Date.now() - submittedAgoMin * MIN);
  return m.TestAttempt.create({
    tuitionId: ids.tuition, testId, batchId: ids.batch, studentId: ids[who], startedAt: new Date(submittedAt.getTime() - 10 * MIN),
    answers: result.answers, score: result.score, maxScore: result.maxScore, correctCount: result.correctCount,
    wrongCount: result.wrongCount, skippedCount: result.skippedCount, submittedAt, timeTakenSeconds: 600,
  });
}

/** An attempt not yet submitted: with an extension it keeps the room unreleased; without one its time is up. */
async function unfinished(testId: string, who: string, extendedMin?: number) {
  return m.TestAttempt.create({
    tuitionId: ids.tuition, testId, batchId: ids.batch, studentId: ids[who], startedAt: new Date(Date.now() - 100 * MIN),
    answers: [{ index: 0, selected: "A", correct: null, version: 1 }], maxScore: 12,
    ...(extendedMin ? { individualDeadline: new Date(Date.now() + extendedMin * MIN) } : {}),
  });
}

const revisions = async (...testIds: string[]) =>
  Object.fromEntries((await m.TestRoom.find({ _id: { $in: testIds } }).select("controlRevision").lean<{ _id: unknown; controlRevision?: number }[]>()).map((t) => [String(t._id), t.controlRevision ?? 0]));
const ticks = (before: Record<string, number>, after: Record<string, number>) => Object.fromEntries(Object.keys(before).map((id) => [id, after[id] - before[id]]));
const isMarked = async (id: string) => !!(await m.TestRoom.findById(id).select("resultsReleasedAt").lean<{ resultsReleasedAt?: Date | null }>())?.resultsReleasedAt;
/** A released room is locked once by the request that first decides it (and marks it); after that, never. */
const releasedLocks = async (id: string) => (await isMarked(id) ? 0 : 1);

function req(path: string, who: string) {
  return new NextRequest(`${BASE}${path}`, { method: "GET", headers: { authorization: `Bearer ${tokens[who]}` } });
}
/* eslint-disable @typescript-eslint/no-explicit-any */
async function json(res: Response, status = 200): Promise<any> {
  const body = await res.json();
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(body)}`);
  return body;
}
const overview = async (who: string) => json(await m.overviewRoute.GET(req("/api/student/overview", who), {} as never));
const studentAnalysis = async (who: string, student: string) => json(await m.studentAnalysisRoute.GET(req(`/api/analysis/student/${ids[student]}`, who), { params: { id: ids[student] } }));
const batchAnalysis = async (who: string) => json(await m.batchAnalysisRoute.GET(req(`/api/analysis/batch/${ids.batch}`, who), { params: { id: ids.batch } }));

const rooms: Record<string, string> = {};

before(async () => {
  mongod = process.env.RELEASE_DECISIONS_STANDALONE === "1"
    ? await MongoMemoryServer.create()
    : await MongoMemoryReplSet.create({ replSet: { count: 1, configSettings: { electionTimeoutMillis: 3000 } } });
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "release_decisions";
  process.env.JWT_SECRET = "release-decisions-test-jwt-secret-0123456789";
  m = await load();
  await m.db.connectDB();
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

  // released: everyone finished. pending: s1 finished more recently, but s2 has an extension running.
  // unattempted: a closed test of the tuition nobody in these responses took.
  rooms.released = await room("Released test");
  await submitted(rooms.released, "s1", { 0: "A", 1: "B", 2: "C" }, 40);
  await submitted(rooms.released, "s2", { 0: "B" }, 45);
  rooms.pending = await room("Pending test", 10);
  await submitted(rooms.pending, "s1", { 0: "B", 1: "C", 2: "A" }, 15);
  await unfinished(rooms.pending, "s2", 30);
  rooms.unattempted = await room("Unattempted test");
});

after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await mongod?.stop();
});

describe("releasedOnly with a request's decisions", () => {
  test("decides each room once however often the request asks", async () => {
    const before = await revisions(rooms.released, rooms.pending);
    const decisions = new Map<string, Promise<boolean>>();
    const tests = [{ _id: rooms.released }, { _id: rooms.pending }];
    const [first, second] = await Promise.all([m.completion.releasedOnly(tests, decisions), m.completion.releasedOnly(tests, decisions)]);
    assert.deepEqual(first.map((t) => t._id), [rooms.released]);
    assert.deepEqual(second.map((t) => t._id), [rooms.released]);
    assert.deepEqual(ticks(before, await revisions(rooms.released, rooms.pending)), { [rooms.released]: 1, [rooms.pending]: 1 });
  });

  test("without decisions every call still takes the lock", async () => {
    const before = await revisions(rooms.released);
    await m.completion.releasedOnly([{ _id: rooms.released }]);
    await m.completion.releasedOnly([{ _id: rooms.released }]);
    assert.deepEqual(ticks(before, await revisions(rooms.released)), { [rooms.released]: 2 });
  });
});

describe("student home", () => {
  test("locks each closed test once and keeps a peer's pending test hidden", async () => {
    const before = await revisions(rooms.released, rooms.pending, rooms.unattempted);
    const releasedOnce = await releasedLocks(rooms.released);
    const body = await overview("s1");
    // The pending test was submitted more recently but its marks stay hidden.
    assert.equal(body.insight.lastResult.title, "Released test");
    assert.equal(body.insight.lastResult.score, 12);
    // Topic stats count only the released test: three right answers in one test. Overall needs 10 answers
    // from 2 sessions (quest-ai/classify.ts), so Motion isn't rated yet, and the pending test adds nothing.
    assert.deepEqual(body.insight.strong, []);
    assert.deepEqual(body.insight.weak, []);
    assert.deepEqual(ticks(before, await revisions(rooms.released, rooms.pending, rooms.unattempted)), { [rooms.released]: releasedOnce, [rooms.pending]: 1, [rooms.unattempted]: 0 });
    assert.ok(await isMarked(rooms.released));
    const { topicStatsByStudent } = await import("@/lib/topic-stats");
    const stats = (await topicStatsByStudent([new (await import("mongoose")).Types.ObjectId(ids.s1)])).get(String(ids.s1))!;
    assert.deepEqual(stats.map((s) => [s.topic, s.answered, s.correct, s.level]), [["Motion", 3, 3, "not-enough"]]);
  });
});

describe("profile analysis", () => {
  test("a student's analysis counts only released tests and leaves unattempted rooms alone", async () => {
    const before = await revisions(rooms.released, rooms.pending, rooms.unattempted);
    const releasedOnce = await releasedLocks(rooms.released);
    const body = await studentAnalysis("teacher", "s1");
    assert.deepEqual(body.tests.map((t: any) => t.title), ["Released test"]);
    assert.equal(body.summary.testsTaken, 1);
    assert.equal(body.summary.answered, 3);
    assert.deepEqual(ticks(before, await revisions(rooms.released, rooms.pending, rooms.unattempted)), { [rooms.released]: releasedOnce, [rooms.pending]: 1, [rooms.unattempted]: 0 });
    assert.ok(await isMarked(rooms.released));
  });

  test("the student sees the same analysis of themselves", async () => {
    const body = await studentAnalysis("s1", "s1");
    assert.deepEqual(body.tests.map((t: any) => t.title), ["Released test"]);
  });

  test("the batch analysis counts only released tests and leaves unattempted rooms alone", async () => {
    const before = await revisions(rooms.released, rooms.pending, rooms.unattempted);
    const releasedOnce = await releasedLocks(rooms.released);
    const body = await batchAnalysis("teacher");
    const row = (who: string) => body.students.find((s: any) => s.student.id === ids[who]);
    assert.equal(row("s1").testsTaken, 1);
    assert.equal(row("s1").averagePercent, 100);
    assert.equal(row("s2").testsTaken, 1);
    assert.deepEqual(ticks(before, await revisions(rooms.released, rooms.pending, rooms.unattempted)), { [rooms.released]: releasedOnce, [rooms.pending]: 1, [rooms.unattempted]: 0 });
    assert.ok(await isMarked(rooms.released));
  });

  test("an expired attempt the student never submitted is scored and counted, as before", async () => {
    const lapsed = await room("Lapsed test");
    await unfinished(lapsed, "s1");
    const body = await studentAnalysis("teacher", "s1");
    assert.deepEqual(body.tests.map((t: any) => t.title).sort(), ["Lapsed test", "Released test"]);
    const scored = await m.TestAttempt.findOne({ testId: lapsed, studentId: ids.s1 }).lean<{ submittedAt: Date | null; score: number }>();
    assert.ok(scored?.submittedAt, "the lapsed attempt was finalized under the room lock");
    assert.equal(scored?.score, 4);
  });
});
