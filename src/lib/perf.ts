import { AsyncLocalStorage } from "node:async_hooks";
import mongoose from "mongoose";

// Phase 0 of the Redis plan (measure first). With QUEST_PERF=1 every API
// response carries a Server-Timing header: how long the server took, how many
// database operations the request made and how long it waited for a test's
// room lock. The load simulator (scripts/load/exam-sim.mts) reads it.
// Unset, the only cost is one check per request.
//
//   Server-Timing: app;dur=41.2, db;desc=9, lock;dur=120;desc=3
//                  (ms in the handler, DB operations, ms waiting / tries for the lock)

export const perfOn = process.env.QUEST_PERF === "1";

export interface Tally {
  db: number;
  lockTries: number;
  lockMs: number;
}

const current = new AsyncLocalStorage<Tally>();

// Mongoose calls this as each operation is sent, in the caller's async
// context, so the operation counts for the request that made it.
if (perfOn) {
  mongoose.set("debug", () => {
    const tally = current.getStore();
    if (tally) tally.db += 1;
  });
}

/** Runs one request, counting what it does. */
export async function measured<T>(run: () => Promise<T>): Promise<{ result: T; tally: Tally; ms: number }> {
  const tally: Tally = { db: 0, lockTries: 0, lockMs: 0 };
  const started = performance.now();
  const result = await current.run(tally, run);
  return { result, tally, ms: performance.now() - started };
}

/** The room lock was busy `tries` times; waited `ms` in all. */
export function lockWaited(tries: number, ms: number) {
  const tally = current.getStore();
  if (!tally) return;
  tally.lockTries += tries;
  tally.lockMs += ms;
}

export const serverTiming = ({ tally, ms }: { tally: Tally; ms: number }) =>
  `app;dur=${ms.toFixed(1)}, db;desc=${tally.db}, lock;dur=${Math.round(tally.lockMs)};desc=${tally.lockTries}`;
