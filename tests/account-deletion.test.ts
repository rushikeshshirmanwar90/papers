// Deleting accounts from the app (App Store guideline 5.1.1(v)) and completing a
// tuition owner's request from the admin console, against a throwaway in-memory
// MongoDB. Run with: npx tsx --test tests/account-deletion.test.ts
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { NextRequest } from "next/server";

const BASE = "http://localhost:3000";
let mongod: MongoMemoryServer | undefined;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  const [del, adminTuition, overview, adminSession, auth, db] = await Promise.all([
    import("@/app/api/auth/me/delete/route"),
    import("@/app/api/admin/tuitions/[id]/route"),
    import("@/app/api/admin/overview/route"),
    import("@/lib/admin-session"),
    import("@/lib/auth"),
    import("@/lib/db"),
  ]);
  return {
    del,
    adminTuition,
    overview,
    adminSession,
    auth,
    db,
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    Batch: (await import("@/models/Batch")).default,
    Announcement: (await import("@/models/Announcement")).default,
  };
}

const ids: Record<string, string> = {};
const tokens: Record<string, string> = {};
const PASSWORD = "correct-horse-battery";

const req = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
  new NextRequest(`${BASE}${path}`, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
const bearer = (who: string) => ({ authorization: `Bearer ${tokens[who]}` });
const admin = async () => ({ cookie: `${m.adminSession.ADMIN_COOKIE}=${await m.adminSession.signAdminSession()}`, origin: BASE, host: "localhost:3000" });

async function json(res: Response, status: number) {
  const body = await res.json();
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(body)}`);
  return body;
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "account_deletion_test";
  process.env.JWT_SECRET = "account-deletion-jwt-secret-0123456789abcdef";
  process.env.ADMIN_API_KEY = "account-deletion-admin-key-0123456789abcdef";
  m = await load();
  await m.db.connectDB();

  const hash = await m.auth.hashPassword(PASSWORD);
  const tuition = await m.Tuition.create({ name: "Pune Classes" });
  const user = (email: string, role: string | null, tid: unknown) => m.User.create({ email, name: email.split("@")[0], passwordHash: hash, role, tuitionId: tid, emailVerified: true });
  const owner = await user("owner@test.local", "tuition", tuition._id);
  const teacher = await user("teacher@test.local", "teacher", tuition._id);
  const student = await user("student@test.local", "student", tuition._id);
  const loner = await user("loner@test.local", null, null);
  const batch = await m.Batch.create({ tuitionId: tuition._id, name: "JEE A", program: "JEE", track: "JEE", standard: "11th", subjects: ["Physics"] });
  await m.Announcement.create({ tuitionId: tuition._id, title: "Hello", authorId: owner._id, batchIds: [] });
  for (const [k, u] of Object.entries({ owner, teacher, student, loner })) {
    tokens[k] = await m.auth.signToken(u);
    ids[k] = String(u._id);
  }
  ids.tuition = String(tuition._id);
  ids.batch = String(batch._id);
});

after(async () => {
  await (await import("mongoose")).default.disconnect();
  await mongod?.stop();
});

describe("deleting an account in the app", () => {
  test("a wrong password deletes nothing", async () => {
    await json(await m.del.DELETE(req("DELETE", "/api/auth/me/delete", bearer("loner"), { password: "nope" }), {}), 400);
    assert.ok(await m.User.exists({ _id: ids.loner }));
  });

  test("someone not in a tuition yet is deleted at once", async () => {
    const res = await json(await m.del.DELETE(req("DELETE", "/api/auth/me/delete", bearer("loner"), { password: PASSWORD }), {}), 200);
    assert.equal(res.requested, undefined);
    assert.equal(await m.User.exists({ _id: ids.loner }), null);
  });

  test("a tuition owner's deletion is a request the admin sees", async () => {
    const res = await json(await m.del.DELETE(req("DELETE", "/api/auth/me/delete", bearer("owner"), { password: PASSWORD }), {}), 200);
    assert.equal(res.requested, true);
    assert.ok((await m.User.findById(ids.owner))?.deletionRequestedAt, "recorded");
    const overview = await json(await m.overview.GET(req("GET", "/api/admin/overview", await admin()), {}), 200);
    assert.deepEqual(overview.attention.deletionRequests.map((d: { name: string }) => d.name), ["Pune Classes"]);
  });
});

describe("completing it from the admin console", () => {
  test("needs the tuition's name typed exactly", async () => {
    await json(await m.adminTuition.DELETE(req("DELETE", `/api/admin/tuitions/${ids.tuition}`, await admin(), { confirmName: "Pune" }), { params: { id: ids.tuition } }), 400);
    assert.ok(await m.Tuition.exists({ _id: ids.tuition }));
  });

  test("deletes the tuition and its owner; members keep accounts without it", async () => {
    await json(await m.adminTuition.DELETE(req("DELETE", `/api/admin/tuitions/${ids.tuition}`, await admin(), { confirmName: "pune classes" }), { params: { id: ids.tuition } }), 200);
    assert.equal(await m.Tuition.exists({ _id: ids.tuition }), null);
    assert.equal(await m.User.exists({ _id: ids.owner }), null);
    assert.equal(await m.Batch.exists({ _id: ids.batch }), null);
    assert.equal(await m.Announcement.countDocuments({ tuitionId: ids.tuition }), 0);
    for (const who of ["teacher", "student"]) {
      const u = await m.User.findById(ids[who]);
      assert.ok(u, `${who} keeps the account`);
      assert.equal(u!.tuitionId, null);
      assert.equal(u!.role, null);
    }
  });
});
