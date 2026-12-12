// Redis plan step 5d (2b): requireMember reuses a login's checks from Redis, and
// every writer of what it checks forgets them, so turning an account or a
// tuition off, a password change, leaving a tuition or changing batch still
// take effect at once. Real Redis + a throwaway in-memory MongoDB; skipped
// without TEST_REDIS_URL (`docker run --rm -p 6390:6379 redis:7.4-alpine`).
// Run with: TEST_REDIS_URL=redis://127.0.0.1:6390 npx tsx --test tests/session-cache.test.ts
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import Redis from "ioredis";
import { MongoMemoryServer } from "mongodb-memory-server";
import { NextRequest } from "next/server";

const url = process.env.TEST_REDIS_URL;
const skip = url ? false : "set TEST_REDIS_URL to run against a real Redis";
const prefix = `quest-test-${process.pid}-${Date.now()}`;
const BASE = "http://localhost:3000";
const ADMIN_KEY = "session-cache-admin-key-0123456789abcdef";

let mongod: MongoMemoryServer | undefined;
let admin: Redis;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    auth: await import("@/lib/auth"),
    http: await import("@/lib/http"),
    sessions: await import("@/lib/session-cache"),
    redis: await import("@/lib/infra/redis"),
    db: await import("@/lib/db"),
    student: await import("@/app/api/tuition/students/[id]/route"),
    studentPassword: await import("@/app/api/tuition/students/[id]/password/route"),
    teacher: await import("@/app/api/tuition/teachers/[id]/route"),
    batch: await import("@/app/api/tuition/batches/[id]/route"),
    changePassword: await import("@/app/api/auth/change-password/route"),
    adminUser: await import("@/app/api/admin/users/[id]/route"),
    adminTuition: await import("@/app/api/admin/tuitions/[id]/route"),
    testList: await import("@/app/api/tests/route"),
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    Batch: (await import("@/models/Batch")).default,
  };
}

type Who = { token: string; id: string };
let owner: Who;
let tuitionId: string;
let batchA: string;
let batchB: string;

const req = (method: string, path: string, auth: { token?: string; adminKey?: string }, body?: unknown) =>
  new NextRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}),
      ...(auth.adminKey ? { "x-admin-key": auth.adminKey } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

async function ok(res: Response) {
  const body = await res.json();
  assert.equal(res.status, 200, `expected 200, got ${res.status}: ${JSON.stringify(body)}`);
  return body;
}

const ctx = (id: string) => ({ params: { id } });

/** What an exam route's requireMember says for this token: the session, or the refusal's status. */
async function member(token: string) {
  try {
    return await m.auth.requireMember(req("GET", "/api/tests", { token }));
  } catch (error) {
    if (error instanceof m.http.HttpError) return error.status;
    throw error;
  }
}

/** A cached session for this login, checked to be in Redis. */
async function warm(who: Who) {
  const session = await member(who.token);
  assert.equal(typeof session, "object", `expected a session, got ${String(session)}`);
  await until(async () => (await admin.exists(`${prefix}:c:session:${who.id}`)) === 1);
  return session;
}

async function until(check: () => Promise<boolean>, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail("timed out waiting");
}

let n = 0;
async function newUser(role: "student" | "teacher", extra: Record<string, unknown> = {}): Promise<Who> {
  const user = await m.User.create({
    email: `u${++n}@test.local`, name: `User ${n}`, passwordHash: await m.auth.hashPassword("old-password-123"), role, tuitionId, emailVerified: true,
    ...(role === "student" ? { program: "JEE", track: "JEE", standard: "12th", batchId: batchA } : { subjects: ["Physics"] }),
    ...extra,
  });
  return { token: await m.auth.signToken(user), id: String(user._id) };
}

before(async () => {
  if (!url) return;
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "session_cache_test";
  process.env.JWT_SECRET = "session-cache-jwt-secret-0123456789abcdef";
  process.env.ADMIN_API_KEY = ADMIN_KEY;
  for (const name of Object.keys(process.env)) if (name.startsWith("REDIS_") || name === "CACHE_DISABLED") delete process.env[name];
  process.env.REDIS_URL = url;
  process.env.REDIS_PREFIX = prefix;
  admin = new Redis(url);
  m = await load();
  await m.db.connectDB();

  const tuition = await m.Tuition.create({ name: "Cache Classes" });
  tuitionId = String(tuition._id);
  const batch = (name: string) => m.Batch.create({ tuitionId, name, program: "JEE", track: "JEE", standard: "12th", subjects: ["Physics"] });
  batchA = String((await batch("A"))._id);
  batchB = String((await batch("B"))._id);
  const o = await m.User.create({ email: "owner@test.local", name: "Owner", passwordHash: "x", role: "tuition", tuitionId, emailVerified: true });
  owner = { token: await m.auth.signToken(o), id: String(o._id) };
});

after(async () => {
  if (!url) return;
  await m.redis.closeRedis();
  const keys = await admin.keys(`${prefix}:*`);
  if (keys.length) await admin.del(...keys);
  await admin.quit();
  await (await import("mongoose")).default.disconnect();
  await mongod?.stop();
});

describe("requireMember's session cache", { skip }, () => {
  beforeEach(async () => {
    // Each test starts with the tuition on (one test turns it off).
    await m.Tuition.updateOne({ _id: tuitionId }, { active: true });
    await m.sessions.forgetTuition(tuitionId);
  });

  test("reuses the checks: a change nobody forgets is served until forgotten; requireUser sees it at once", async () => {
    const kid = await newUser("student");
    const session = await warm(kid);
    assert.equal(typeof session === "object" && String(session.user.batchId), batchA);
    assert.equal(typeof session === "object" && session.role, "student");

    // Behind the cache's back (as a script would): still served from Redis.
    await m.User.updateOne({ _id: kid.id }, { active: false });
    assert.equal(typeof (await member(kid.token)), "object");
    await assert.rejects(m.auth.requireUser(req("GET", "/api/tests", { token: kid.token })), { status: 401 });

    await m.sessions.forgetSession(kid.id);
    assert.equal(await member(kid.token), 401);
  });

  test("the session's ids come back as ObjectIds, and the exam list works with it", async () => {
    const kid = await newUser("student");
    await warm(kid);
    const session = await member(kid.token);
    assert.ok(typeof session === "object");
    assert.equal(session.user._id.constructor.name, "ObjectId");
    assert.equal(session.user.batchId?.constructor.name, "ObjectId");
    assert.equal(session.user.tuitionId?.constructor.name, "ObjectId");
    await ok(await m.testList.GET(req("GET", "/api/tests", { token: kid.token }), {}));
  });

  test("the tuition turns a student off: refused at once", async () => {
    const kid = await newUser("student");
    await warm(kid);
    await ok(await m.student.PATCH(req("PATCH", `/api/tuition/students/${kid.id}`, { token: owner.token }, { active: false }), ctx(kid.id)));
    assert.equal(await member(kid.token), 401);
  });

  test("the tuition sets a student's password: the old login is refused at once", async () => {
    const kid = await newUser("student");
    await warm(kid);
    await ok(await m.studentPassword.POST(req("POST", `/api/tuition/students/${kid.id}/password`, { token: owner.token }, { password: "new-password-123" }), ctx(kid.id)));
    assert.equal(await member(kid.token), 401);
  });

  test("a student changes their own password: the old token is refused, the new one works", async () => {
    const kid = await newUser("student");
    await warm(kid);
    const body = await ok(await m.changePassword.POST(req("POST", "/api/auth/change-password", { token: kid.token }, { currentPassword: "old-password-123", newPassword: "new-password-456" }), {}));
    assert.equal(await member(kid.token), 401);
    assert.equal(typeof (await member(body.token)), "object");
  });

  test("a student moved to another batch: the new batch at once", async () => {
    const kid = await newUser("student");
    await warm(kid);
    await ok(await m.student.PATCH(req("PATCH", `/api/tuition/students/${kid.id}`, { token: owner.token }, { batchId: batchB }), ctx(kid.id)));
    const session = await member(kid.token);
    assert.equal(typeof session === "object" && String(session.user.batchId), batchB);
  });

  test("a student taken out of the tuition: refused at once", async () => {
    const kid = await newUser("student");
    await warm(kid);
    await ok(await m.student.DELETE(req("DELETE", `/api/tuition/students/${kid.id}`, { token: owner.token }), ctx(kid.id)));
    assert.equal(await member(kid.token), 403);
  });

  test("the tuition turns a teacher off, and the admin turns a user off: refused at once", async () => {
    const teacher = await newUser("teacher");
    await warm(teacher);
    await ok(await m.teacher.PATCH(req("PATCH", `/api/tuition/teachers/${teacher.id}`, { token: owner.token }, { active: false }), ctx(teacher.id)));
    assert.equal(await member(teacher.token), 401);

    const kid = await newUser("student");
    await warm(kid);
    await ok(await m.adminUser.PATCH(req("PATCH", `/api/admin/users/${kid.id}`, { adminKey: ADMIN_KEY }, { active: false }), ctx(kid.id)));
    assert.equal(await member(kid.token), 401);
  });

  test("the admin turns the tuition off: everyone in it is refused at once; on again, let in", async () => {
    const kid = await newUser("student");
    await warm(kid);
    await ok(await m.adminTuition.PATCH(req("PATCH", `/api/admin/tuitions/${tuitionId}`, { adminKey: ADMIN_KEY }, { active: false }), ctx(tuitionId)));
    assert.equal(await member(kid.token), 401);
    assert.equal(await member(owner.token), 401);
    await ok(await m.adminTuition.PATCH(req("PATCH", `/api/admin/tuitions/${tuitionId}`, { adminKey: ADMIN_KEY }, { active: true }), ctx(tuitionId)));
    assert.equal(typeof (await member(kid.token)), "object");
  });

  test("a batch deleted: its students have no batch at once", async () => {
    const extra = String((await m.Batch.create({ tuitionId, name: "Gone", program: "JEE", track: "JEE", standard: "12th", subjects: ["Physics"] }))._id);
    const kid = await newUser("student", { batchId: extra });
    await warm(kid);
    await ok(await m.batch.DELETE(req("DELETE", `/api/tuition/batches/${extra}`, { token: owner.token }), ctx(extra)));
    const session = await member(kid.token);
    assert.equal(typeof session === "object" && session.user.batchId, null);
  });

  test("a write racing a read is forgotten again a moment later", async () => {
    const kid = await newUser("student");
    await warm(kid);
    await m.User.updateOne({ _id: kid.id }, { active: false });
    await m.sessions.forgetSession(kid.id);
    // A request that read MongoDB before the write puts the old value back.
    await admin.set(`${prefix}:c:session:${kid.id}`, JSON.stringify({ _id: kid.id, role: "student", tuitionId, batchId: batchA, active: true, accountStatus: "active", mustChangePassword: false, tokenVersion: 0 }), "EX", 30);
    assert.equal(typeof (await member(kid.token)), "object");
    await until(async () => (await member(kid.token)) === 401, 4000);
  });
});
