// The tuition web console: an owner's login in an httpOnly cookie, accepted by
// the owner routes. Against a throwaway in-memory MongoDB.
// Run with: npx tsx --test tests/tuition-console.test.ts
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { NextRequest } from "next/server";

const BASE = "http://localhost:3000";
const HOST = "localhost:3000";
const PASSWORD = "owner-password-1";

let mongod: MongoMemoryServer | undefined;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  const [session, batches, enrollments, exportRoute, changePassword, auth, tuitionSession, db] = await Promise.all([
    import("@/app/api/tuition/session/route"),
    import("@/app/api/tuition/batches/route"),
    import("@/app/api/tuition/enrollments/route"),
    import("@/app/api/tuition/people/export/route"),
    import("@/app/api/auth/change-password/route"),
    import("@/lib/auth"),
    import("@/lib/tuition-session"),
    import("@/lib/db"),
  ]);
  return {
    session,
    batches,
    enrollments,
    exportRoute,
    changePassword,
    auth,
    tuitionSession,
    db,
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
  };
}

const ids: Record<string, string> = {};

const req = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
  new NextRequest(`${BASE}${path}`, {
    method,
    headers: { host: HOST, ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

async function json(res: Response, status: number) {
  const body = await res.json();
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(body)}`);
  return body;
}

/** Logs in through the console's route and returns the Cookie header to send. */
async function logIn(email: string, password = PASSWORD) {
  const res = await m.session.POST(req("POST", "/api/tuition/session", { origin: BASE }, { email, password }), {});
  await json(res, 200);
  const token = res.headers.get("set-cookie")?.match(new RegExp(`${m.tuitionSession.TUITION_COOKIE}=([^;]+)`))?.[1];
  assert.ok(token, "the login sets the cookie");
  return `${m.tuitionSession.TUITION_COOKIE}=${token}`;
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "tuition_console_test";
  process.env.JWT_SECRET = "tuition-console-jwt-secret-0123456789abcdef";
  m = await load();
  await m.db.connectDB();

  const passwordHash = await m.auth.hashPassword(PASSWORD);
  const tuition = await m.Tuition.create({ name: "Latur Classes" });
  const other = await m.Tuition.create({ name: "Other Classes" });
  const user = (email: string, role: string, tid: unknown, extra: Record<string, unknown> = {}) =>
    m.User.create({ email, name: email.split("@")[0], passwordHash, role, tuitionId: tid, emailVerified: true, ...extra });
  await user("owner@test.local", "tuition", tuition._id);
  await user("other-owner@test.local", "tuition", other._id);
  await user("teacher@test.local", "teacher", tuition._id, { subjects: ["Physics"] });
  await user("mine@test.local", "student", tuition._id, { program: "JEE", standard: "11th" });
  await user("theirs@test.local", "student", other._id, { program: "JEE", standard: "11th" });
  ids.tuition = String(tuition._id);
});

after(async () => {
  await (await import("mongoose")).default.disconnect();
  await mongod?.stop();
});

describe("logging in to the tuition console", () => {
  test("an owner logs in and the cookie is httpOnly and same-site", async () => {
    const res = await m.session.POST(req("POST", "/api/tuition/session", { origin: BASE }, { email: "owner@test.local", password: PASSWORD }), {});
    const body = await json(res, 200);
    assert.equal(body.user.tuition.name, "Latur Classes");
    const cookie = res.headers.get("set-cookie") ?? "";
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=strict/i);
  });

  test("teachers and students are refused: they use the app", async () => {
    await json(await m.session.POST(req("POST", "/api/tuition/session", {}, { email: "teacher@test.local", password: PASSWORD }), {}), 403);
    await json(await m.session.POST(req("POST", "/api/tuition/session", {}, { email: "mine@test.local", password: PASSWORD }), {}), 403);
  });

  test("a wrong password is a 401", async () => {
    await json(await m.session.POST(req("POST", "/api/tuition/session", {}, { email: "owner@test.local", password: "nope-nope-nope" }), {}), 401);
  });

  test("GET tells the console who is logged in; no cookie is a 401", async () => {
    const cookie = await logIn("owner@test.local");
    const body = await json(await m.session.GET(req("GET", "/api/tuition/session", { cookie }), {}), 200);
    assert.equal(body.user.email, "owner@test.local");
    await json(await m.session.GET(req("GET", "/api/tuition/session"), {}), 401);
  });

  test("log out clears the cookie", async () => {
    const res = await m.session.DELETE(req("DELETE", "/api/tuition/session", { origin: BASE }), {});
    await json(res, 200);
    assert.match(res.headers.get("set-cookie") ?? "", /Max-Age=0/i);
  });
});

describe("the owner routes with the console's cookie", () => {
  test("creates and lists batches in the owner's own tuition", async () => {
    const cookie = await logIn("owner@test.local");
    const made = await json(await m.batches.POST(req("POST", "/api/tuition/batches", { cookie, origin: BASE }, { name: "JEE 11 A", program: "JEE", standard: "11th" }), {}), 200);
    assert.equal(made.batch.name, "JEE 11 A");
    const list = await json(await m.batches.GET(req("GET", "/api/tuition/batches", { cookie }), {}), 200);
    assert.deepEqual(list.batches.map((b: { name: string }) => b.name), ["JEE 11 A"]);
    const otherCookie = await logIn("other-owner@test.local");
    const theirs = await json(await m.batches.GET(req("GET", "/api/tuition/batches", { cookie: otherCookie }), {}), 200);
    assert.equal(theirs.batches.length, 0, "another tuition's owner doesn't see it");
  });

  test("changes from another site, or with no Origin, are refused", async () => {
    const cookie = await logIn("owner@test.local");
    await json(await m.batches.POST(req("POST", "/api/tuition/batches", { cookie, origin: "https://evil.example" }, { name: "X", program: "JEE", standard: "11th" }), {}), 403);
    await json(await m.batches.POST(req("POST", "/api/tuition/batches", { cookie }, { name: "X", program: "JEE", standard: "11th" }), {}), 403);
    await json(await m.batches.POST(req("POST", "/api/tuition/batches", { cookie, origin: "null" }, { name: "X", program: "JEE", standard: "11th" }), {}), 403);
  });

  test("a teacher's or student's token in the cookie counts for nothing", async () => {
    const student = await m.User.findOne({ email: "mine@test.local" });
    const cookie = `${m.tuitionSession.TUITION_COOKIE}=${await m.auth.signToken(student!)}`;
    await json(await m.batches.GET(req("GET", "/api/tuition/batches", { cookie }), {}), 401);
  });

  test("an app request's Bearer token wins over the cookie", async () => {
    const cookie = await logIn("owner@test.local");
    const student = await m.User.findOne({ email: "mine@test.local" });
    const authorization = `Bearer ${await m.auth.signToken(student!)}`;
    await json(await m.batches.GET(req("GET", "/api/tuition/batches", { cookie, authorization }), {}), 403);
  });

  test("lists the requests waiting for the owner", async () => {
    const cookie = await logIn("owner@test.local");
    const body = await json(await m.enrollments.GET(req("GET", "/api/tuition/enrollments", { cookie }), {}), 200);
    assert.ok(Array.isArray(body.enrollments));
  });

  test("the CSV export only has the owner's own tuition", async () => {
    const cookie = await logIn("owner@test.local");
    const res = await m.exportRoute.GET(req("GET", `/api/tuition/people/export?role=student&tuitionId=${"0".repeat(24)}`, { cookie }), {});
    assert.equal(res.status, 200);
    const csv = await res.text();
    assert.match(csv, /mine@test\.local/);
    assert.doesNotMatch(csv, /theirs@test\.local/, "another tuition's student isn't in it, whatever tuitionId is asked for");
    await json(await m.exportRoute.GET(req("GET", "/api/tuition/people/export?role=tuition", { cookie }), {}), 400);
  });

  test("changing the password ends the old cookie; logging in again works", async () => {
    const cookie = await logIn("owner@test.local");
    await json(await m.changePassword.POST(req("POST", "/api/auth/change-password", { cookie, origin: BASE }, { currentPassword: PASSWORD, newPassword: "a-new-password-2" }), {}), 200);
    await json(await m.batches.GET(req("GET", "/api/tuition/batches", { cookie }), {}), 401);
    const fresh = await logIn("owner@test.local", "a-new-password-2");
    await json(await m.batches.GET(req("GET", "/api/tuition/batches", { cookie: fresh }), {}), 200);
  });
});
