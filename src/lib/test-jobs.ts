import { DelayedError, type Job } from "bullmq";
import type { Types } from "mongoose";
import { deadlineOf, finalize } from "@/lib/attempts";
import { enqueue, schedule, unschedule, type JobData } from "@/lib/infra/queues";
import { membersOf, pushOnce } from "@/lib/push";
import { completionReleased } from "@/lib/test-completion";
import TestAttempt, { type TestAttemptDoc } from "@/models/TestAttempt";
import TestRoom, { type TestRoomDoc } from "@/models/TestRoom";

// Things that happen at a test's own times, run by the worker (tests queue),
// instead of waiting for the next request to notice:
//   close     at closesAt: scores the attempts left and releases the results,
//             so every later read takes the released fast path, no lock.
//   deadline  at each attempt's deadline: submits it, so the teacher's
//             monitor shows it on time and the end of a test isn't one burst.
//   remind    10 min before opensAt, only with TEST_REMINDERS=true.
//   sweep     every 10 min: adds any of the above that is missing (Redis
//             lost, a deploy, tests set before this existed).
//
// The jobs call the same locked functions the requests use, so correctness
// stays with the room lock: a job and a request racing do the work once.
// Without Redis or a worker nothing is scheduled and the next request does
// the work, as before. Each job id is fixed (close-<test>, deadline-<attempt>)
// so adding one twice is harmless; a changed time replaces it.

const SLACK_MS = 3000; // after the moment itself, so the deadline has surely passed on every clock
const REMIND_BEFORE_MS = 10 * 60_000;
const RECHECK_MS = 10 * 60_000; // a closed test kept open by a suspension or extension is looked at again
const GIVE_UP_AFTER_MS = 24 * 3600_000; // ... for a day; after that the next request decides, as before
const SWEEP_CLOSED_DAYS = 7;
const SWEEP_AHEAD_MS = 2 * 24 * 3600_000;
export const SWEEP_EVERY_MS = 10 * 60_000;

const flag = (name: string) => process.env[name] === "true";
const remindersOn = () => flag("TEST_REMINDERS");
const resultsPushOn = () => flag("TEST_RESULTS_PUSH");

const closeId = (testId: unknown) => `close-${String(testId)}`;
const remindId = (testId: unknown) => `remind-${String(testId)}`;
const deadlineId = (attemptId: unknown) => `deadline-${String(attemptId)}`;

type Times = { _id: unknown; opensAt: Date; closesAt: Date };
type DeadlineRoom = Pick<TestRoomDoc, "durationMinutes" | "closesAt" | "manuallyEndedAt">;
type DeadlineAttempt = Pick<TestAttemptDoc, "startedAt" | "individualDeadline"> & { _id: unknown; submittedAt?: Date | null; suspendedAt?: Date | null };

/** Scheduling never breaks the request that asked for it. */
async function quietly(what: string, work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    console.warn(`[tests] couldn't schedule ${what}:`, error instanceof Error ? error.message : error);
  }
}

/** A test was set, or its times changed: its close (and reminder) at the new times. */
export function scheduleTest(test: Times) {
  return quietly(`test ${String(test._id)}`, async () => {
    const testId = String(test._id);
    await schedule("tests", "close", { testId }, new Date(test.closesAt.getTime() + SLACK_MS), closeId(testId), true);
    const remindAt = test.opensAt.getTime() - REMIND_BEFORE_MS;
    if (remindersOn() && remindAt > Date.now()) await schedule("tests", "remind", { testId }, new Date(remindAt), remindId(testId), true);
    else await unschedule("tests", remindId(testId));
  });
}

/** A teacher ended the test now: release at once, no reminder. */
export function testEnded(test: { _id: unknown }) {
  return quietly(`end of ${String(test._id)}`, async () => {
    await unschedule("tests", remindId(test._id));
    await schedule("tests", "close", { testId: String(test._id) }, new Date(), closeId(test._id), true);
  });
}

/** A test was cancelled: nothing left to run. */
export function testCancelled(testId: unknown) {
  return quietly(`cancelled ${String(testId)}`, async () => {
    await unschedule("tests", closeId(testId));
    await unschedule("tests", remindId(testId));
  });
}

/**
 * An attempt started, or its deadline changed (extend, resume): its deadline
 * job. replace for a changed deadline; without it an existing job is kept.
 */
export function scheduleDeadline(test: DeadlineRoom & { _id: unknown }, attempt: DeadlineAttempt, replace = false) {
  return quietly(`deadline of ${String(attempt._id)}`, async () => {
    if (attempt.submittedAt || attempt.suspendedAt) {
      if (replace) await unschedule("tests", deadlineId(attempt._id));
      return;
    }
    const at = new Date(deadlineOf(test as TestRoomDoc, attempt).getTime() + SLACK_MS);
    await schedule("tests", "deadline", { testId: String(test._id), attemptId: String(attempt._id) }, at, deadlineId(attempt._id), replace);
  });
}

/** Puts the running job off until `at` (BullMQ: not a failure, no try used up). */
async function later(job: Job, token: string | undefined, at: number): Promise<never> {
  await job.moveToDelayed(at, token);
  throw new DelayedError();
}

export const TEST_HANDLERS = {
  close: async ({ testId }: JobData["tests"]["close"], job: Job, token?: string) => {
    const room = await TestRoom.findById(testId).select("tuitionId title opensAt closesAt manuallyEndedAt resultsReleasedAt") as TestRoomDoc | null;
    if (!room) return { gone: true };
    if (room.resultsReleasedAt) return { released: true };
    const now = Date.now();
    // The close moved later (a request changed it and this job wasn't replaced): wait for it.
    if (!room.manuallyEndedAt && room.closesAt.getTime() > now) return later(job, token, room.closesAt.getTime() + SLACK_MS);
    if (await completionReleased(room)) {
      await queueInsights(testId);
      if (resultsPushOn()) await resultsAreOut(room);
      return { released: true };
    }
    // Kept open by an extension or a suspension awaiting the teacher: look again
    // at the next extended deadline, or in a while, for up to a day.
    if (now - room.closesAt.getTime() > GIVE_UP_AFTER_MS) return { released: false, gaveUp: true };
    const next = await TestAttempt.findOne({ testId, submittedAt: null, suspendedAt: null, individualDeadline: { $gt: new Date(now) } })
      .sort({ individualDeadline: 1 }).select("individualDeadline").lean<{ individualDeadline: Date }>();
    return later(job, token, Math.min(next ? next.individualDeadline.getTime() + SLACK_MS : Infinity, now + RECHECK_MS));
  },

  deadline: async ({ testId, attemptId }: JobData["tests"]["deadline"], job: Job, token?: string) => {
    const attempt = await TestAttempt.findById(attemptId) as TestAttemptDoc | null;
    if (!attempt || attempt.submittedAt) return { submitted: true };
    // Waits for the teacher; resuming schedules a new deadline.
    if (attempt.suspendedAt) return { suspended: true };
    const test = await TestRoom.findById(testId) as TestRoomDoc | null;
    if (!test) return { gone: true };
    // Extended since this job was set: wait for the new deadline.
    const due = deadlineOf(test, attempt).getTime();
    if (due > Date.now()) return later(job, token, due + SLACK_MS);
    // The same expiry path a request takes: re-checked under the room lock.
    const done = await finalize(test, attempt, new Date(), true);
    return { submitted: !!done.submittedAt, suspended: !!done.suspendedAt };
  },

  remind: async ({ testId }: JobData["tests"]["remind"]) => {
    if (!remindersOn()) return { off: true };
    const room = await TestRoom.findById(testId).select("tuitionId batchId title opensAt durationMinutes roster manuallyEndedAt") as TestRoomDoc | null;
    if (!room || room.manuallyEndedAt) return { gone: true };
    // Moved since: its own reminder is scheduled for the new time.
    if (Math.abs(room.opensAt.getTime() - REMIND_BEFORE_MS - Date.now()) > 2 * 60_000) return { moved: true };
    const students = room.roster?.length
      ? room.roster.filter((r) => r.allowed).map((r) => r.studentId)
      : await membersOf(String(room.tuitionId), [room.batchId], ["student"]);
    await pushOnce(`remind:${testId}:${room.opensAt.getTime()}`, students, {
      title: `Starting soon: ${room.title}`,
      body: `Opens in 10 minutes · ${room.durationMinutes} min. Open it from your Tests tab.`,
      data: { tab: "tests", kind: "test", testId },
    });
    return { students: students.length };
  },

  /** Quest AI: every student's topics, and the AI content to prepare (lib/quest-ai/test-insights.ts). */
  insights: async ({ testId }: JobData["tests"]["insights"]) => {
    const { computeTestInsights } = await import("@/lib/quest-ai/test-insights");
    return computeTestInsights(testId);
  },

  sweep: async () => {
    const now = Date.now();
    let ensured = 0; // jobs added, or already there
    const add = async (out: Promise<{ queued: boolean }>) => void ((await out).queued && ensured++);

    // Released in the last week (by a job or by a request) without Quest AI insights yet.
    const released = await TestRoom.find({ resultsReleasedAt: { $gt: new Date(now - SWEEP_CLOSED_DAYS * 86_400_000) } }).select("_id").limit(500).lean<{ _id: Types.ObjectId }[]>();
    if (released.length) {
      const { INSIGHT_RUNS, needsRun } = await import("@/lib/quest-ai/test-insights");
      const { aiQueueReady } = await import("@/lib/quest-ai/queue");
      // Also one prepared while the AI was off: once it is on, its explanations are queued.
      const background = await aiQueueReady();
      const runs = new Map((await TestRoom.db.collection(INSIGHT_RUNS).find({ _id: { $in: released.map((r) => String(r._id)) } as never }).toArray()).map((d) => [String(d._id), { ...d, _id: String(d._id) }]));
      for (const room of released) if (needsRun(runs.get(String(room._id)), background)) await add(queueInsights(String(room._id)));
    }

    // Closed in the last week with results not marked: decide now.
    const closed = await TestRoom.find({ resultsReleasedAt: null, closesAt: { $lte: new Date(now), $gt: new Date(now - SWEEP_CLOSED_DAYS * 86_400_000) } })
      .select("_id").limit(500).lean<{ _id: Types.ObjectId }[]>();
    for (const room of closed) await add(enqueue("tests", "close", { testId: String(room._id) }, { jobId: closeId(room._id) }));

    // Open now or opening soon: their close (and reminder) jobs; an existing job is kept.
    const upcoming = await TestRoom.find({ manuallyEndedAt: null, closesAt: { $gt: new Date(now) }, opensAt: { $lt: new Date(now + SWEEP_AHEAD_MS) } })
      .select("_id opensAt closesAt durationMinutes manuallyEndedAt").limit(500).lean<(DeadlineRoom & Times & { _id: Types.ObjectId })[]>();
    for (const room of upcoming) {
      await add(schedule("tests", "close", { testId: String(room._id) }, new Date(room.closesAt.getTime() + SLACK_MS), closeId(room._id)));
      const remindAt = room.opensAt.getTime() - REMIND_BEFORE_MS;
      if (remindersOn() && remindAt > now) await add(schedule("tests", "remind", { testId: String(room._id) }, new Date(remindAt), remindId(room._id)));
    }

    // Attempts running in open tests: their deadline jobs.
    const open = new Map(upcoming.filter((r) => r.opensAt.getTime() <= now).map((r) => [String(r._id), r]));
    if (open.size) {
      const running = await TestAttempt.find({ testId: { $in: [...open.keys()] }, submittedAt: null, suspendedAt: null })
        .select("_id testId startedAt individualDeadline").lean<(DeadlineAttempt & { testId: Types.ObjectId })[]>();
      for (const attempt of running) {
        const room = open.get(String(attempt.testId))!;
        const at = new Date(deadlineOf(room as TestRoomDoc, attempt).getTime() + SLACK_MS);
        await add(schedule("tests", "deadline", { testId: String(room._id), attemptId: String(attempt._id) }, at, deadlineId(attempt._id)));
      }
    }
    return { closed: closed.length, upcoming: upcoming.length, ensured };
  },
};

/** Quest AI insights for a released test, once (fixed id). */
function queueInsights(testId: string) {
  return enqueue("tests", "insights", { testId }, { jobId: `insights-${testId}` });
}

/** "Results are out" for the students who wrote the test (TEST_RESULTS_PUSH=true), once per test. */
async function resultsAreOut(room: TestRoomDoc) {
  const students = await TestAttempt.distinct("studentId", { testId: room._id, submittedAt: { $ne: null } });
  await pushOnce(`results:${String(room._id)}`, students, {
    title: `Results are out: ${room.title}`,
    body: "See your score, your topics and what to study next in your Tests tab.",
    data: { tab: "tests", kind: "test", testId: String(room._id) },
  });
}
