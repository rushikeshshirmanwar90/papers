import { hydrateCompletion, hydrateCompletions, type ReleaseDecisions } from "@/lib/test-completion";
import { hasManagedAccess, accessOf, batchesOfTest } from '@/lib/test-access';
import { Types } from "mongoose";
import type { MemberSession } from "@/lib/auth";
import { HttpError, badRequest, isObjectId, notFound } from "@/lib/http";
import { batchFor } from "@/lib/teaching";
import { questionsOf } from "@/lib/test-content";
import Batch from "@/models/Batch";
import TestAttempt, { type TestAttemptDoc } from "@/models/TestAttempt";
import TestRoom, { type TestQuestion, type TestRoomDoc } from "@/models/TestRoom";
import User from "@/models/User";

export const MAX_TEST_QUESTIONS = 300;
const MAX_TEXT = 20000;

/**
 * Where a test is in its life. It is worked out from opensAt and closesAt (UTC)
 * every time, never stored, so it can't disagree with the times.
 */
export type TestStatus = "scheduled" | "open" | "closed";

export function statusOf(test: Pick<TestRoomDoc, "opensAt" | "closesAt"> & Partial<Pick<TestRoomDoc, "pendingResolution" | "manuallyEndedAt">>, now = Date.now()): TestStatus {
  if (test.opensAt.getTime() > now) return "scheduled";
  if (test.manuallyEndedAt) return "closed";
  if (test.pendingResolution) return "open";
  if (test.closesAt && test.closesAt.getTime() <= now) return "closed";
  return "open";
}

/** The latest a student can start and still get the whole time limit: the test closes then, minus its duration. */
export function lastStartOf(test: Pick<TestRoomDoc, "closesAt" | "durationMinutes">): Date | null {
  return test.closesAt ? new Date(test.closesAt.getTime() - test.durationMinutes * 60 * 1000) : null;
}

const MINUTE = 60 * 1000;
const zone = { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" } as const;
const inIndia = (date: Date) => date.toLocaleString("en-IN", zone);

/**
 * When a test opens and closes, checked against the clock at this moment.
 * `startNow` takes the opening time from the server's clock, not the phone's.
 * The window between the two must fit the whole time limit, so a student who
 * starts at the last permitted moment still gets all of it.
 */
export function resolveSchedule(input: { startNow: boolean; opensAt: Date | null; closesAt: Date | null; durationMinutes: number }, now = Date.now()) {
  const opensAt = input.startNow ? new Date(now) : input.opensAt;
  if (!opensAt) throw badRequest("Pick when the test opens, or start it now.");
  if (!input.startNow && opensAt.getTime() <= now) throw badRequest("The opening time has already passed. Pick a time from now on.");
  const closesAt = input.closesAt;
  if (!closesAt) throw badRequest("Pick when the test closes.");
  if (closesAt.getTime() <= opensAt.getTime()) throw badRequest("The test must close after it opens.");
  if (closesAt.getTime() - opensAt.getTime() < input.durationMinutes * MINUTE) {
    throw badRequest(
      `The test is open from ${inIndia(opensAt)} to ${inIndia(closesAt)}, which is shorter than its ${input.durationMinutes}-minute time limit. Close it later or shorten the time limit.`
    );
  }
  return { opensAt, closesAt };
}

/** Marks for a right answer and taken off for a wrong one. */
export function readMarking(body: Record<string, unknown>, current = { marksPerQuestion: 4, negativeMarks: 0 }) {
  const read = (value: unknown, fallback: number, min: number, label: string) => {
    if (value === undefined || value === null || value === "") return fallback;
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > 100) throw badRequest(`${label} must be from ${min} to 100.`);
    return Math.round(n * 100) / 100;
  };
  const marksPerQuestion = read(body.marksPerQuestion, current.marksPerQuestion, 1, "Marks for a right answer");
  const negativeMarks = read(body.negativeMarks, current.negativeMarks, 0, "Marks taken off for a wrong answer");
  if (negativeMarks > marksPerQuestion) throw badRequest("Marks taken off can't be more than the marks for a right answer.");
  return { marksPerQuestion, negativeMarks };
}

export function readDuration(value: unknown, fallback: number) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 600) throw badRequest("The time limit must be 1 to 600 minutes.");
  return n;
}

const str = (value: unknown, max = MAX_TEXT) => (typeof value === "string" ? value.slice(0, max) : "");
const urlList = (value: unknown) =>
  Array.isArray(value) ? value.filter((u): u is string => typeof u === "string" && u.length > 0 && u.length <= 2000).slice(0, 12) : [];

/** The test's questions from the app: copies of bank questions, possibly edited by the teacher. */
export function readQuestions(value: unknown): TestQuestion[] {
  if (!Array.isArray(value) || value.length === 0) throw badRequest("Pick at least one question.");
  if (value.length > MAX_TEST_QUESTIONS) throw badRequest(`A test can have at most ${MAX_TEST_QUESTIONS} questions.`);
  return value.map((raw, i) => {
    const q = (raw ?? {}) as Record<string, unknown>;
    const questionText = str(q.questionText);
    if (!questionText.trim()) throw badRequest(`Question ${i + 1} has no text.`);
    const answerType = ["MCQ", "Numerical"].includes(String(q.answerType)) ? String(q.answerType) : "MCQ";
    const correctAnswer = str(q.correctAnswer, 100).trim();
    if (answerType === "MCQ" && correctAnswer && !/^[ABCD]$/.test(correctAnswer)) {
      throw badRequest(`Question ${i + 1}'s answer must be A, B, C or D.`);
    }
    const options = (q.optionDiagramUrls ?? {}) as Record<string, unknown>;
    return {
      sourceId: isObjectId(q._id) ? new Types.ObjectId(q._id) : null,
      subject: str(q.subject, 40),
      standard: str(q.standard, 10),
      chapter: str(q.chapter, 200),
      topic: str(q.topic, 200),
      difficulty: str(q.difficulty, 20),
      questionText,
      optionA: str(q.optionA),
      optionB: str(q.optionB),
      optionC: str(q.optionC),
      optionD: str(q.optionD),
      answerType,
      correctAnswer,
      explanation: str(q.explanation),
      diagramUrls: urlList(q.diagramUrls),
      optionDiagramUrls: { A: urlList(options.A), B: urlList(options.B), C: urlList(options.C), D: urlList(options.D) },
      explanationDiagramUrls: urlList(q.explanationDiagramUrls),
    };
  });
}

export function readWhen(value: unknown, label: string, fallback: Date | null): Date | null {
  if (value === undefined) return fallback;
  if (value === null || value === "") return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw badRequest(`${label} isn't a valid date and time.`);
  return date;
}

/** The test, if the user may see it; and whether they may change it (the tuition, or the teacher who set it).
 * `decisions` shares the request's release decision with later checks (see ReleaseDecisions).
 * A student's `access` comes back too, so the route need not work it out again.
 * `exam: true` is for a student's exam actions: the calls a running exam makes every few
 * seconds (status, heartbeat, answers), and start and submit, which every student makes
 * at about the same time. With as little work as their answers need:
 * - the test without its questions and solutions, most of the document (see withQuestions);
 * - for a student, only their own roster row (a roster has a row per student of the
 *   batches). So the room must never be written back from this copy (the access
 *   route's $set of the whole roster would drop the other rows): exam routes don't;
 * - the student's attempt, looked up once for the access check and the route (`attempt`;
 *   `withAttempt: false` when the route doesn't use it: a cheaper "has one?" check then);
 * - while the test is live, no completion check: it only feeds statusOf, which these
 *   calls don't use. A closed test still gets it (it may release the results). */
export async function testFor(session: MemberSession, id: unknown, decisions?: ReleaseDecisions, { exam = false, withAttempt = exam }: { exam?: boolean; withAttempt?: boolean } = {}) {
  if (!isObjectId(id)) throw notFound("This test");
  const filter = { _id: id, tuitionId: session.tuitionId };
  const test = exam && session.role === "student"
    ? (await studentRooms(filter, session.user._id))[0] ?? null
    : (await TestRoom.findOne(filter, exam ? { questions: 0 } : undefined)) as TestRoomDoc | null;
  if (!test) throw notFound("This test");
  let access: Awaited<ReturnType<typeof accessOf>> | null = null;
  let attempt: TestAttemptDoc | null | undefined;
  if (session.role === 'student') {
    if (withAttempt) attempt = (await TestAttempt.findOne({ testId: test._id, tuitionId: session.tuitionId, studentId: session.user._id })) as TestAttemptDoc | null;
    access = await accessOf(test, session, attempt === undefined ? undefined : !!attempt);
    if (!access.visible) throw notFound('This test');
  } else if (session.role === 'teacher') {
    const visible = await Promise.all(batchesOfTest(test).map(id => batchFor(session, id).then(() => true, () => false)));
    if (!visible.some(Boolean) && String(test.teacherId) !== session.userId) throw notFound('This test');
  }
  const canEdit = session.role === "tuition" || (session.role === "teacher" && String(test.teacherId) === session.userId);
  const live = !test.manuallyEndedAt && test.closesAt.getTime() > Date.now();
  if (!(exam && live)) await hydrateCompletion(test, decisions);
  return { test, canEdit, access, attempt };
}

/**
 * Rooms as a student's requests need them: without the questions, and with only the
 * student's own roster row. A roster has a row per student of the batches, so with 1,000
 * students on a test every student request would otherwise build 1,000 rows (and the
 * start rush ran out of memory). Never write a room back from these copies: the access
 * route's $set of the whole roster would drop the other rows.
 */
export async function studentRooms(filter: Record<string, unknown>, studentId: unknown, { sort, limit }: { sort?: Record<string, 1 | -1>; limit?: number } = {}): Promise<TestRoomDoc[]> {
  let query = TestRoom.find(filter, { questions: 0, roster: { $elemMatch: { studentId } } });
  if (sort) query = query.sort(sort);
  if (limit) query = query.limit(limit);
  const rooms = (await query) as TestRoomDoc[];
  // Without a row for the student the roster isn't returned at all, so a test that is
  // managed only because it has a roster (older ones, without accessVersion) would look
  // unmanaged: those are read again with their whole roster.
  const hidden = rooms.filter((t) => !t.roster && t.accessVersion !== 1 && t.audienceMode !== "selected").map((t) => t._id);
  if (!hidden.length) return rooms;
  const whole = new Map(((await TestRoom.find({ _id: { $in: hidden }, roster: { $type: "array" } }, { questions: 0 })) as TestRoomDoc[]).map((t) => [String(t._id), t]));
  return rooms.map((t) => whole.get(String(t._id)) ?? t);
}

/** How many questions each test has, counted in MongoDB: lists load tests
 * without their questions, which are most of each document. */
export async function questionCountsOf(tests: Pick<TestRoomDoc, "_id">[]): Promise<Map<string, number>> {
  if (!tests.length) return new Map();
  const rows = await TestRoom.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { _id: { $in: tests.map((t) => t._id) } } },
    { $project: { n: { $size: { $ifNull: ["$questions", []] } } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

/** The test with its questions, loading them if testFor left them out. */
export async function withQuestions(test: TestRoomDoc): Promise<TestRoomDoc> {
  if (test.questions) return test;
  const full = (await TestRoom.findById(test._id)) as TestRoomDoc | null;
  if (!full) throw notFound("This test");
  full.pendingResolution = test.pendingResolution;
  return full;
}

/**
 * withQuestions for a student's room once the test is open: the questions from this
 * process's copy (test-content) instead of reading the whole room again with every
 * roster row. Read only, like the room it is given (see studentRooms).
 */
export async function withCachedQuestions(test: TestRoomDoc): Promise<TestRoomDoc> {
  if (test.questions) return test;
  if (test.opensAt.getTime() > Date.now()) return withQuestions(test);
  Object.defineProperty(test, "questions", { value: await questionsOf(test), configurable: true, enumerable: false, writable: true });
  return test;
}

/** requireTestAccess with the access testFor already worked out. */
export function mustBeAllowed(access: { allowed: boolean } | null) {
  if (!access?.allowed) throw new HttpError(403, 'Approval Required');
}

export function mustEdit(canEdit: boolean) {
  if (!canEdit) throw new HttpError(403, "Only the teacher who set this test (or the tuition) can change it.");
}

export const maxScoreFor = (questionCount: number, marksPerQuestion: number) => Math.round(questionCount * marksPerQuestion * 100) / 100;
export const maxScoreOf = (test: Pick<TestRoomDoc, "questions" | "marksPerQuestion">) => maxScoreFor(test.questions.length, test.marksPerQuestion);

/** Tests as lists show them: when, how long, how many have taken it and the average. */
/** `questionCounts`: for tests loaded without their questions (see questionCountsOf). */
/**
 * `classCounts: false` leaves out who started, submitted and is invited, and the
 * average (0 and null): the app shows them to teachers only, and every student
 * counting the whole batch on every Tests tab adds up to students² work in a test.
 */
export async function testSummaries(tests: TestRoomDoc[], decisions?: ReleaseDecisions, questionCounts?: Map<string, number>, { classCounts = true } = {}) {
  const ids = tests.map((t) => t._id);
  // Reconcile first so summaries include the attempts finalized at closing.
  const now = Date.now();
  await hydrateCompletions(tests, decisions);
  const [batches, teachers, stats, students] = await Promise.all([
    Batch.find({ _id: { $in: tests.flatMap(batchesOfTest) } }).select("name").lean<{ _id: Types.ObjectId; name: string }[]>(),
    User.find({ _id: { $in: tests.map((t) => t.teacherId) } }).select("name").lean<{ _id: Types.ObjectId; name: string }[]>(),
    !classCounts ? [] : TestAttempt.aggregate<{ _id: Types.ObjectId; started: number; submitted: number; avg: number | null; studentIds: Types.ObjectId[] }>([
      { $match: { testId: { $in: ids } } },
      {
        $group: {
          _id: "$testId",
          started: { $sum: 1 },
          studentIds: { $addToSet: '$studentId' },
          submitted: { $sum: { $cond: [{ $ne: ["$submittedAt", null] }, 1, 0] } },
          avg: { $avg: { $cond: [{ $ne: ["$submittedAt", null] }, "$score", null] } },
        },
      },
    ]),
    classCounts
      ? User.find({ tuitionId: { $in: tests.map(t => t.tuitionId) }, role: 'student', batchId: { $in: tests.flatMap(batchesOfTest) }, active: true, accountStatus: { $ne: 'invited' }, mustChangePassword: { $ne: true } }).select('batchId').lean<{ _id: Types.ObjectId; batchId: Types.ObjectId }[]>()
      : [],
  ]);
  // Freeze the list clock before completion checks. Crossing closesAt while
  // loading aggregates cannot release a stale average ahead of an extension.
  return tests.map((t) => {
    const s = stats.find((x) => String(x._id) === String(t._id));
    const questionCount = questionCounts?.get(String(t._id)) ?? t.questions?.length ?? 0;
    // Sets, not a roster scan per student (students × roster rows per test).
    const testBatches = new Set(batchesOfTest(t).map(String));
    const allowed = classCounts && hasManagedAccess(t) ? new Set((t.roster ?? []).filter(r => r.allowed).map(r => String(r.studentId))) : null;
    return {
      id: String(t._id),
      accessVersion: hasManagedAccess(t) ? 1 : undefined,
      audienceMode: t.audienceMode,
      batches: batchesOfTest(t).map(id => ({ id: String(id), name: batches.find(b => String(b._id) === String(id))?.name ?? 'Former batch' })),
      title: t.title,
      batch: { id: String(t.batchId), name: batches.find((b) => String(b._id) === String(t.batchId))?.name ?? "" },
      teacher: { id: String(t.teacherId), name: teachers.find((u) => String(u._id) === String(t.teacherId))?.name ?? "" },
      subject: t.subject,
      standard: t.standard,
      questionCount,
      marksPerQuestion: t.marksPerQuestion,
      negativeMarks: t.negativeMarks,
      maxScore: maxScoreFor(questionCount, t.marksPerQuestion),
      durationMinutes: t.durationMinutes,
      opensAt: t.opensAt,
      closesAt: t.closesAt,
      lastStartAt: lastStartOf(t),
      status: statusOf(t, now),
      pendingResolution: !!t.pendingResolution,
      createdAt: t.createdAt,
      /** Students who have opened it, finished or not: once any have, it can't be edited. */
      started: s?.started ?? 0,
      submitted: s?.submitted ?? 0,
      batchStudents: new Set([
        ...students.filter(student => testBatches.has(String(student.batchId)) && (!allowed || allowed.has(String(student._id)))).map(student => String(student._id)),
        ...(s?.studentIds ?? []).map(String),
      ]).size,
      averageScore: statusOf(t, now) === "closed" && s?.avg != null ? Math.round(s.avg * 10) / 10 : null,
    };
  });
}
