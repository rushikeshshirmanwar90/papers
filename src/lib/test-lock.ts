import { randomUUID } from 'node:crypto';
import { Types, type ClientSession } from 'mongoose';
import { HttpError } from '@/lib/http';
import { lockWaited } from '@/lib/perf';
import { questionsOf } from '@/lib/test-content';
import ExamHold from '@/models/ExamHold';
import TestRoom, { type TestRoomDoc } from '@/models/TestRoom';

type LockTarget = Pick<TestRoomDoc, '_id'> & Partial<Pick<TestRoomDoc, 'tuitionId'>>;
type LockedRun<T> = (fresh: TestRoomDoc, session: ClientSession) => Promise<T>;

/** All attempt mutations and completion decisions serialize on their room.
 * Transactions retry conflicts with saves, extensions, resume and hard stop.
 * A standalone server (self-hosted, no replica set) has no transactions, so
 * there the room is held by a short lease instead: still one at a time, but
 * a failed run is not rolled back.
 * Student actions on their own attempt may use withStudentLock instead: they
 * then wait only for their own other actions and for this lock, which first
 * waits for the student actions already running (EXAM_LOCKING_DESIGN.md). */
export async function withTestLock<T>(test: LockTarget, run: LockedRun<T>): Promise<T> {
  if (await supportsTransactions()) {
    return TestRoom.db.transaction(session => claim(test, run, session));
  }
  return withLease(test, run);
}

async function claim<T>(test: LockTarget, run: LockedRun<T>, session: ClientSession): Promise<T> {
  const fresh = await TestRoom.findOneAndUpdate(
    { _id: test._id, ...(test.tuitionId ? { tuitionId: test.tuitionId } : {}) },
    { $inc: { controlRevision: 1 } }, { returnDocument: 'after', session },
  ) as TestRoomDoc | null;
  if (!fresh) throw new HttpError(404, 'Test not found.');
  return run(fresh, session);
}

// Asked once per process: replica set members and mongos support transactions.
let transactions: Promise<boolean> | undefined;
function supportsTransactions(): Promise<boolean> {
  transactions ??= TestRoom.db.asPromise()
    .then(conn => conn.db!.admin().command({ hello: 1 }))
    .then(hello => Boolean(hello.setName) || hello.msg === 'isdbgrid')
    .catch(error => { transactions = undefined; throw error; });
  return transactions;
}

const LEASE_MS = 30_000; // a crashed holder frees the room after this
const HOLD_MS = 15_000;  // a crashed student action frees its attempt after this
const WAIT_MS = 10_000;  // give up waiting for a busy room after this
const busy = () => new HttpError(503, 'This test is busy. Please try again.');
const pause = () => new Promise(resolve => setTimeout(resolve, 25 + Math.random() * 50));

/** Student actions take a hold on their own attempt instead of the room
 * (EXAM_LOCKING_DESIGN.md). EXAM_STUDENT_LOCKS=true turns it on; off, every
 * action takes the room lock as before. */
export const studentLocksOn = () => process.env.EXAM_STUDENT_LOCKS === 'true';

// Requests in this process for the same room (or the same student's attempt)
// queue here, in order, and only the one at the front asks MongoDB. Without
// it every waiter polled MongoDB every 25-75 ms, and past ~30 students those
// polls starved the request holding the room (measured: REDIS_BULLMQ_PLAN.md
// §5). Other processes (the worker, a second web container) still meet in
// MongoDB, at the lease or the hold.
const queues = new Map<string, Promise<void>>();

/** Runs `run` when the requests queued before it for `key` are done, or
 * answers 503 at `deadline`. `queued`: it had to wait behind another. */
async function inLine<T>(key: string, deadline: number, run: (queued: boolean) => Promise<T>): Promise<T> {
  const queued = queues.has(key);
  const ahead = queues.get(key) ?? Promise.resolve();
  let done!: () => void;
  const mine = ahead.then(() => new Promise<void>((resolve) => (done = resolve)));
  queues.set(key, mine);
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), deadline - Date.now())));
    const reached = await Promise.race([ahead.then(() => true), late]);
    clearTimeout(timer);
    if (!reached) throw busy();
    return await run(queued);
  } finally {
    // `done` is set once the queue reaches this request; a request that gave
    // up waiting lets the ones behind it go as soon as it is reached.
    void ahead.then(() => done());
    if (queues.get(key) === mine) void mine.then(() => { if (queues.get(key) === mine) queues.delete(key); });
  }
}

async function withLease<T>(test: LockTarget, run: LockedRun<T>): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  const asked = Date.now();
  // The native collection is used so the lease fields bypass the schema. It
  // does not cast ids as the model does, so a string id is cast here first.
  const { _id } = TestRoom.castObject({ _id: test._id }) as { _id: Types.ObjectId };
  return inLine(String(_id), deadline, queued => withLeaseHeld(_id, test, run, deadline, asked, queued));
}

async function withLeaseHeld<T>(_id: Types.ObjectId, test: LockTarget, run: LockedRun<T>, deadline: number, asked: number, queued: boolean): Promise<T> {
  const token = randomUUID();
  for (let tries = 0; ; tries++) {
    const now = new Date();
    const taken = await TestRoom.collection.updateOne(
      { _id, $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: { $lte: now } }] },
      { $set: { lockedUntil: new Date(now.getTime() + LEASE_MS), lockToken: token } },
    );
    if (taken.matchedCount === 1) {
      // Waits in this process's queue count as one try.
      if (tries || queued) lockWaited(tries + (queued ? 1 : 0), Date.now() - asked);
      break;
    }
    if (!(await TestRoom.exists({ _id: test._id }))) throw new HttpError(404, 'Test not found.');
    if (Date.now() > deadline) throw busy();
    await pause();
  }

  try {
    // The lease is taken, so no new student action starts on this room; wait
    // for the ones already running (they finish in milliseconds).
    while (await ExamHold.exists({ testId: _id, until: { $gt: new Date() } })) {
      if (Date.now() > deadline) throw busy();
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    const session = await TestRoom.db.startSession();
    try {
      return await claim(test, run, session);
    } finally {
      await session.endSession();
    }
  } finally {
    await TestRoom.collection.updateOne({ _id, lockToken: token }, { $unset: { lockedUntil: '', lockToken: '' } });
  }
}

/**
 * A student's action on their own attempt (start, save, submit, scoring, a
 * heartbeat with news). It waits for that student's other actions and for
 * the room lock (teacher actions), never for other students:
 *   1. take the student's hold (an ExamHold document);
 *   2. read the room: if a teacher holds it, give the hold back and wait;
 *   3. run with that copy of the room, its questions from the cache;
 *   4. give the hold back.
 * The student writes the hold and then reads the room; withTestLock writes
 * the room and then reads the holds, so one always sees the other and they
 * never run together (EXAM_LOCKING_DESIGN.md §4.4).
 * `fresh` has no `roster` unless asked for (only starting needs it, and only
 * the student's own row), and is never saved. Off (EXAM_STUDENT_LOCKS) or with
 * transactions: withTestLock.
 */
export async function withStudentLock<T>(test: LockTarget, studentId: unknown, run: LockedRun<T>, { roster = false } = {}): Promise<T> {
  if (!studentLocksOn() || await supportsTransactions()) return withTestLock(test, run);
  const deadline = Date.now() + WAIT_MS;
  const asked = Date.now();
  const { _id } = TestRoom.castObject({ _id: test._id }) as { _id: Types.ObjectId };
  const key = `${_id}:${String(studentId)}`;
  return inLine(key, deadline, async queued => {
    for (let tries = queued ? 1 : 0; ; tries++) {
      if (Date.now() > deadline) throw busy();
      const token = randomUUID();
      if (!(await takeHold(key, _id, token))) {
        await pause(); // this student's action in another process
        continue;
      }
      try {
        const filter = { _id, ...(test.tuitionId ? { tuitionId: test.tuitionId } : {}) };
        // Starting needs only this student's roster row (a roster has one per student).
        let raw = await TestRoom.collection.findOne(filter, { projection: { questions: 0, roster: roster ? { $elemMatch: { studentId: new Types.ObjectId(String(studentId)) } } : 0 } });
        // No row for them: a test managed only by having a roster (no accessVersion) must still look managed (see studentRooms).
        if (raw && roster && !raw.roster && raw.accessVersion !== 1 && raw.audienceMode !== 'selected') raw = await TestRoom.collection.findOne(filter, { projection: { questions: 0 } });
        if (!raw) throw new HttpError(404, 'Test not found.');
        if (raw.lockedUntil instanceof Date && raw.lockedUntil > new Date()) {
          await ExamHold.deleteOne({ _id: key, token });
          await teacherDone(_id, deadline);
          continue;
        }
        if (tries) lockWaited(tries, Date.now() - asked);
        const fresh = TestRoom.hydrate(raw) as TestRoomDoc;
        // The questions without loading them into this document: the
        // cached copy shadows the (empty) field. Read only, never saved.
        // Not open yet: nothing scores or checks answers (starting refuses).
        const questions = fresh.opensAt.getTime() > Date.now() ? [] : await questionsOf(fresh);
        Object.defineProperty(fresh, 'questions', { value: questions, configurable: true, enumerable: false, writable: true });
        const session = await TestRoom.db.startSession();
        try {
          return await run(fresh, session);
        } finally {
          await session.endSession();
        }
      } finally {
        await ExamHold.deleteOne({ _id: key, token });
      }
    }
  });
}

/** The student's hold, if no one else holds it (or theirs expired). */
async function takeHold(key: string, testId: Types.ObjectId, token: string) {
  const now = new Date();
  try {
    await ExamHold.collection.updateOne(
      { _id: key as never, until: { $lte: now } },
      { $set: { testId, until: new Date(now.getTime() + HOLD_MS), token } },
      { upsert: true },
    );
    return true;
  } catch (error) {
    // The upsert's insert hit the existing, unexpired hold.
    if ((error as { code?: number }).code === 11000) return false;
    throw error;
  }
}

// Student actions that found a teacher holding the room wait here, one
// poller per room in this process (not one per student).
const teachers = new Map<string, Promise<void>>();

async function teacherDone(_id: Types.ObjectId, deadline: number) {
  const key = String(_id);
  let free = teachers.get(key);
  if (!free) {
    free = (async () => {
      while (Date.now() <= deadline) {
        const room = await TestRoom.collection.findOne({ _id }, { projection: { lockedUntil: 1 } });
        if (!(room?.lockedUntil instanceof Date) || room.lockedUntil <= new Date()) return;
        await pause();
      }
    })().finally(() => teachers.delete(key));
    teachers.set(key, free);
  }
  await free;
}
