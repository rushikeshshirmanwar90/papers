// Redis/BullMQ plan, Phase 0: with QUEST_PERF=1 every route() response says
// in Server-Timing how long it took, how many DB operations it made and how
// long it waited for the room lock (lib/perf.ts). Standalone MongoDB, as in
// production, so the lock is the lease.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { Types } from "mongoose";
import { NextRequest } from "next/server";

let mongod: MongoMemoryServer;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    http: await import("@/lib/http"),
    lock: await import("@/lib/test-lock"),
    TestRoom: (await import("@/models/TestRoom")).default,
    User: (await import("@/models/User")).default,
  };
}

const timing = (res: Response) => {
  const header = res.headers.get("server-timing") ?? "";
  const [, app, db, lockMs, lockTries] = /app;dur=([\d.]+), db;desc=(\d+), lock;dur=(\d+);desc=(\d+)/.exec(header) ?? [];
  assert.ok(app, `a Server-Timing header, got "${header}"`);
  return { app: Number(app), db: Number(db), lockMs: Number(lockMs), lockTries: Number(lockTries) };
};
const get = () => new NextRequest("http://localhost/api/x");

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "perf_test";
  process.env.QUEST_PERF = "1";
  m = await load();
});

after(async () => {
  await (await import("mongoose")).default.disconnect();
  await mongod.stop();
});

test("a response counts the request's own DB operations", async () => {
  const handler = m.http.route(async () => {
    await m.User.countDocuments({});
    await m.User.findOne({ email: "nobody@x.test" });
    return { ok: true };
  });
  // Two at once: each counts only its own.
  const [a, b] = await Promise.all([handler(get(), {}), handler(get(), {})]);
  assert.equal(timing(a).db, 2);
  assert.equal(timing(b).db, 2);
  assert.equal(timing(a).lockTries, 0);
});

test("errors are measured too", async () => {
  const res = await m.http.route(async () => {
    await m.User.countDocuments({});
    throw new m.http.HttpError(409, "No.");
  })(get(), {});
  assert.equal(res.status, 409);
  assert.equal(timing(res).db, 1);
});

test("waiting for a busy room shows as lock tries and wait time", async () => {
  const room = await m.TestRoom.create({
    tuitionId: new Types.ObjectId(), batchId: new Types.ObjectId(), teacherId: new Types.ObjectId(), title: "Lock", subject: "Physics",
    questions: [], marksPerQuestion: 4, negativeMarks: 1, durationMinutes: 60, opensAt: new Date(), closesAt: new Date(Date.now() + 3600_000),
  });
  let held!: () => void;
  const holding = new Promise<void>((resolve) => (held = resolve));
  const first = m.lock.withTestLock(room, async () => {
    held();
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  await holding;
  const res = await m.http.route(async () => m.lock.withTestLock(room, async () => ({ ok: true })))(get(), {});
  await first;
  const t = timing(res);
  assert.ok(t.lockTries >= 1, `waited, got ${JSON.stringify(t)}`);
  assert.ok(t.lockMs >= 100 && t.lockMs < 1000, `about the 300 ms the room was held, got ${t.lockMs}`);
});
