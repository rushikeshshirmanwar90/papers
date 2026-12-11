import { reconcileVisibilityLocked } from "@/lib/attempt-visibility";
import type { TestAttemptDoc } from "@/models/TestAttempt";
import TestAttempt from '@/models/TestAttempt';
import TestRoom, { type TestRoomDoc } from '@/models/TestRoom';
import type { ClientSession, Types } from 'mongoose';
import { HttpError } from '@/lib/http';
import { withTestLock } from '@/lib/test-lock';
import { deadlineOf, finalizeLocked } from '@/lib/attempts';
import { testEngagements } from '@/lib/engagement/rules';
import { supportsTransactions } from '@/lib/transactions.mjs';

/**
 * One request's release decisions by room id. A release is permanent: once a
 * closed room has no pending attempt, no attempt can start, be extended or be
 * resumed there. So reusing a decision made earlier in the same request never
 * reveals results early; a reused "not yet" only hides them until the next request.
 * Never share one across requests.
 */
export type ReleaseDecisions = Map<string, Promise<boolean>>;
type Room = { _id: unknown; tuitionId?: unknown; resultsReleasedAt?: Date | null };

/**
 * A room whose release was decided and committed. The marker is written only in the
 * deciding transaction (after its room lock write, with the attempts it scored), and a
 * release is permanent, so reading it outside a transaction is safe; a room without it
 * (not released yet, or decided before the marker existed) is decided under the lock.
 */
const marked = (test: Room) => !!test.resultsReleasedAt;

/** Write-once: marks rooms this transaction, holding their locks, decided to release. */
async function markReleased(ids: unknown[], session: ClientSession) {
  if (ids.length) await TestRoom.updateMany({ _id: { $in: ids }, resultsReleasedAt: null }, { $set: { resultsReleasedAt: new Date() } }, { session });
}

/** Drops this request's "not yet" decisions so they are decided again, e.g. after
 * scoring an attempt mid-request. Releases are permanent and are kept. */
export async function forgetUnreleased(decisions: ReleaseDecisions) {
  for (const [id, decided] of [...decisions]) if (!(await decided)) decisions.delete(id);
}

/** Extensions and suspensions awaiting a teacher both keep the room live. */
export async function continuationOf(testId: unknown, now = new Date(), session?: ClientSession, includeSuspended = true) {
  return !!await TestAttempt.exists({ testId, submittedAt: null, ...(includeSuspended
    ? { $or: [{ suspendedAt: { $ne: null } }, { individualDeadline: { $gt: now } }] }
    : { suspendedAt: null, individualDeadline: { $gt: now } }) }).session(session ?? null);
}

export async function hydrateCompletion(test: TestRoomDoc, decisions?: ReleaseDecisions) {
  await hydrateCompletions([test], decisions);
  return test;
}

/** hydrateCompletion for a list: live rooms share one continuation query and
 * closed rooms one lock transaction (completionReleasedMany), not one each. */
export async function hydrateCompletions(tests: TestRoomDoc[], decisions?: ReleaseDecisions) {
  const now = new Date();
  const closed = (t: TestRoomDoc) => t.closesAt?.getTime() <= now.getTime();
  const live = tests.filter(t => !t.manuallyEndedAt && !closed(t));
  const continuing = live.length
    ? new Set((await TestAttempt.distinct('testId', { testId: { $in: live.map(t => t._id) }, submittedAt: null, $or: [{ suspendedAt: { $ne: null } }, { individualDeadline: { $gt: now } }] })).map(String))
    : new Set<string>();
  const released = await decideMany(tests.filter(t => !t.manuallyEndedAt && closed(t)), decisions);
  for (const t of tests) t.pendingResolution = !t.manuallyEndedAt && (closed(t) ? !released.get(String(t._id)) : continuing.has(String(t._id)));
  return tests;
}

/** The release rule for one room whose lock this transaction holds. */
async function decideLocked(fresh: TestRoomDoc, session: ClientSession, finished: TestAttemptDoc[]) {
  // Committed by an earlier decision; this server's clock can't take it back.
  if (fresh.resultsReleasedAt) return true;
  if (fresh.opensAt.getTime() > Date.now() || fresh.closesAt?.getTime() > Date.now()) return false;
  if (!fresh.manuallyEndedAt) {
    const watching = await TestAttempt.find({ testId: fresh._id, tuitionId: fresh.tuitionId, submittedAt: null, suspendedAt: null, visibility: { $ne: null } }).session(session) as TestAttemptDoc[];
    for (const attempt of watching) await reconcileVisibilityLocked(fresh, attempt, session);
  }
  if (fresh.manuallyEndedAt) return true;
  const unfinished = await TestAttempt.find({ testId: fresh._id, tuitionId: fresh.tuitionId, submittedAt: null }).session(session) as TestAttemptDoc[];
  const now = new Date();
  let pending = false;
  for (const attempt of unfinished) {
    if (attempt.suspendedAt || deadlineOf(fresh, attempt) > now) pending = true;
    else finished.push(await finalizeLocked(fresh, attempt, session, now));
  }
  return !pending;
}

export async function completionReleased(test: Room) {
  if (marked(test)) return true;
  let finished: TestAttemptDoc[] = [];
  // The room lock is also used by extension/suspension. An in-flight extension
  // cannot commit after a reader has decided to release the answer key.
  const released = await withTestLock(test as Pick<TestRoomDoc, '_id'>, async (fresh, session) => {
    finished = []; // the lock may retry this callback
    const out = await decideLocked(fresh, session, finished);
    if (out && !fresh.resultsReleasedAt) await markReleased([fresh._id], session);
    return out;
  });
  // Participation XP for attempts this finished, after the lock (idempotent, never throws).
  if (finished.length) await testEngagements(finished.filter(a => a.submittedAt));
  return released;
}

/**
 * completionReleased for several rooms in one transaction instead of one each.
 * Its first write locks every room exactly as withTestLock does (the same
 * controlRevision increment in the same session, held until commit), so each
 * decision still serializes with attempt starts, saves, extensions, resumes and
 * hard stops on its room. A room with no unsubmitted attempt can't be pending and
 * has nothing to score; every other room gets the same locked decision as
 * completionReleased. Newly released rooms are marked with one write in the same
 * transaction. Results are keyed by room id.
 */
export async function completionReleasedMany(tests: Room[]): Promise<Map<string, boolean>> {
  const ids = [...new Set(tests.map(t => String(t._id)))];
  // A standalone server has no transactions: each room is decided under its
  // own lease instead (withTestLock), one at a time, with the same rule.
  if (!(await supportsTransactions((await TestRoom.db.asPromise()).db!))) {
    const out = new Map<string, boolean>();
    for (const t of tests) if (!out.has(String(t._id))) out.set(String(t._id), await completionReleased(t));
    return out;
  }
  let finished: TestAttemptDoc[] = [];
  const released = await TestRoom.db.transaction(async session => {
    finished = []; // the transaction may retry this callback
    const locked = await TestRoom.updateMany({ _id: { $in: ids } }, { $inc: { controlRevision: 1 } }, { session });
    const rooms = await TestRoom.find({ _id: { $in: ids } }).select('tuitionId opensAt closesAt manuallyEndedAt resultsReleasedAt').session(session)
      .lean<{ _id: Types.ObjectId; tuitionId: Types.ObjectId; opensAt: Date; closesAt: Date; manuallyEndedAt?: Date | null; resultsReleasedAt?: Date | null }[]>();
    const byId = new Map(rooms.map(r => [String(r._id), r]));
    // Same outcome as withTestLock for a missing room or one of another tuition (the throw aborts the writes).
    if (locked.matchedCount !== ids.length || tests.some(t => t.tuitionId && String(byId.get(String(t._id))?.tuitionId) !== String(t.tuitionId))) throw new HttpError(404, 'Test not found.');
    const busy = new Set((await TestAttempt.distinct('testId', { testId: { $in: ids }, submittedAt: null }).session(session)).map(String));
    const full = busy.size ? new Map(((await TestRoom.find({ _id: { $in: [...busy] } }).session(session)) as TestRoomDoc[]).map(r => [String(r._id), r])) : new Map<string, TestRoomDoc>();
    const out = new Map<string, boolean>();
    for (const room of rooms) {
      const id = String(room._id);
      out.set(id, room.resultsReleasedAt ? true : busy.has(id)
        ? await decideLocked(full.get(id)!, session, finished)
        : !(room.opensAt.getTime() > Date.now() || room.closesAt?.getTime() > Date.now()));
    }
    await markReleased(rooms.filter(r => out.get(String(r._id)) && !r.resultsReleasedAt).map(r => r._id), session);
    return out;
  });
  if (finished.length) await testEngagements(finished.filter(a => a.submittedAt));
  return released;
}

/** completionReleased, decided once per request when `decisions` is given. */
export function releaseDecision(test: Room, decisions?: ReleaseDecisions) {
  if (!decisions) return completionReleased(test);
  const key = String(test._id);
  if (!decisions.has(key)) decisions.set(key, completionReleased(test));
  return decisions.get(key)!;
}

/** Decisions for several rooms: the ones this request hasn't decided yet share one lock transaction. */
async function decideMany(tests: Room[], decisions: ReleaseDecisions = new Map()) {
  for (const t of tests) if (marked(t) && !decisions.has(String(t._id))) decisions.set(String(t._id), Promise.resolve(true));
  const pending = [...new Map(tests.filter(t => !decisions.has(String(t._id))).map(t => [String(t._id), t])).values()];
  if (pending.length === 1) decisions.set(String(pending[0]._id), completionReleased(pending[0]));
  else if (pending.length) {
    const batch = completionReleasedMany(pending);
    for (const t of pending) decisions.set(String(t._id), batch.then(released => released.get(String(t._id))!));
  }
  const out = new Map<string, boolean>();
  await Promise.all(tests.map(async t => out.set(String(t._id), await decisions.get(String(t._id))!)));
  return out;
}

/** Batch result/analysis callers use this too, so a peer's pending attempt
 * cannot leak answers or marks through another endpoint.
 * One `decisions` map per request decides each room once when several parts
 * of a response ask about the same tests. */
export async function releasedOnly<T extends { _id: unknown; manuallyEndedAt?: Date | null }>(tests: T[], decisions?: ReleaseDecisions) {
  const released = await decideMany(tests, decisions);
  return tests.filter(t => released.get(String(t._id)));
}
