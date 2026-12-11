import { randomUUID } from 'node:crypto';
import type { ClientSession, Types } from 'mongoose';
import { HttpError } from '@/lib/http';
import { lockWaited } from '@/lib/perf';
import TestRoom, { type TestRoomDoc } from '@/models/TestRoom';

type LockTarget = Pick<TestRoomDoc, '_id'> & Partial<Pick<TestRoomDoc, 'tuitionId'>>;
type LockedRun<T> = (fresh: TestRoomDoc, session: ClientSession) => Promise<T>;

/** All attempt mutations and completion decisions serialize on their room.
 * Transactions retry conflicts with saves, extensions, resume and hard stop.
 * A standalone server (self-hosted, no replica set) has no transactions, so
 * there the room is held by a short lease instead: still one at a time, but
 * a failed run is not rolled back. */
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
const WAIT_MS = 10_000;  // give up waiting for a busy room after this

// Requests in this process for the same room queue here, in order, and only
// the one at the front asks MongoDB for the lease. Without it every waiter
// polled MongoDB every 25-75 ms, and past ~30 students those polls starved
// the request holding the room (measured: REDIS_BULLMQ_PLAN.md §5). Other
// processes (the worker, a second web container) still meet at the lease.
const queues = new Map<string, Promise<void>>();

async function withLease<T>(test: LockTarget, run: LockedRun<T>): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  const asked = Date.now();
  // The native collection is used so the lease fields bypass the schema. It
  // does not cast ids as the model does, so a string id is cast here first.
  const { _id } = TestRoom.castObject({ _id: test._id }) as { _id: Types.ObjectId };
  const key = String(_id);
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
    if (!reached) throw new HttpError(503, 'This test is busy. Please try again.');
    return await withLeaseHeld(_id, test, run, deadline, asked, queued);
  } finally {
    // `done` is set once the queue reaches this request; a request that gave
    // up waiting lets the ones behind it go as soon as it is reached.
    void ahead.then(() => done());
    if (queues.get(key) === mine) void mine.then(() => { if (queues.get(key) === mine) queues.delete(key); });
  }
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
    if (Date.now() > deadline) throw new HttpError(503, 'This test is busy. Please try again.');
    await new Promise(resolve => setTimeout(resolve, 25 + Math.random() * 50));
  }

  const session = await TestRoom.db.startSession();
  try {
    return await claim(test, run, session);
  } finally {
    await session.endSession();
    await TestRoom.collection.updateOne({ _id, lockToken: token }, { $unset: { lockedUntil: '', lockToken: '' } });
  }
}
