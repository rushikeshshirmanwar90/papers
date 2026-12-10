// The admin console managing a tuition through the owner routes (x-admin-tuition),
// against a throwaway in-memory MongoDB. Run with: npx tsx --test tests/admin-manage-tuition.test.ts
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { NextRequest } from "next/server";

const BASE = "http://localhost:3000";
const HOST = "localhost:3000";

let mongod: MongoMemoryServer | undefined;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  const [students, teachers, batches, adminUsers, adminExport, adminUser, adminSession, auth, db] = await Promise.all([
    import("@/app/api/tuition/students/route"),
    import("@/app/api/tuition/teachers/route"),
    import("@/app/api/tuition/batches/route"),
    import("@/app/api/admin/users/route"),
    import("@/app/api/admin/users/export/route"),
    import("@/app/api/admin/users/[id]/route"),
    import("@/lib/admin-session"),
    import("@/lib/auth"),
    import("@/lib/db"),
  ]);
  return { students, teachers, batches, adminUsers, adminExport, adminUser, adminSession, auth, db, Tuition: (await import("@/models/Tuition")).default, User: (await import("@/models/User")).default };
}

const ids: Record<string, string> = {};
const tokens: Record<string, string> = {};

async function adminHeaders(extra: Record<string, string> = {}) {
  return { cookie: `${m.adminSession.ADMIN_COOKIE}=${await m.adminSession.signAdminSession()}`, origin: BASE, host: HOST, ...extra };
}

const req = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
  new NextRequest(`${BASE}${path}`, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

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
  process.env.MONGODB_DB = "admin_manage_tuition_test";
  process.env.JWT_SECRET = "admin-manage-jwt-secret-0123456789abcdef";
  process.env.ADMIN_API_KEY = "admin-manage-admin-key-0123456789abcdef";
  m = await load();
  await m.db.connectDB();

  const tuition = await m.Tuition.create({ name: "Latur Classes" });
  const other = await m.Tuition.create({ name: "Other Classes" });
  const noOwner = await m.Tuition.create({ name: "Ownerless Classes" });
  const user = (email: string, role: string, tid: unknown, extra: Record<string, unknown> = {}) =>
    m.User.create({ email, name: email.split("@")[0], passwordHash: "x", role, tuitionId: tid, emailVerified: true, ...extra });
  await user("owner@test.local", "tuition", tuition._id);
  await user("other-owner@test.local", "tuition", other._id);
  await user("theirs@test.local", "teacher", other._id, { subjects: ["Physics"] });
  const kid = await user("kid@test.local", "student", tuition._id, { phone: "9876543210", parentPhone: "=HYPERLINK(1)", program: "JEE", standard: "11th" });
  ids.kid = String(kid._id);
  tokens.kid = await m.auth.signToken(kid);
  ids.tuition = String(tuition._id);
  ids.other = String(other._id);
  ids.noOwner = String(noOwner._id);
});

after(async () => {
  await (await import("mongoose")).default.disconnect();
  await mongod?.stop();
});

describe("the admin managing a tuition", () => {
  test("lists and adds a tuition's teachers, scoped to that tuition only", async () => {
    const headers = await adminHeaders({ "x-admin-tuition": ids.tuition });
    const before = await json(await m.teachers.GET(req("GET", "/api/tuition/teachers", headers), {}), 200);
    assert.equal(before.teachers.length, 0, "the other tuition's teacher isn't listed");
    await json(await m.teachers.POST(req("POST", "/api/tuition/teachers", headers, { name: "Asha", email: "asha@test.local", password: "password123", subjects: ["Physics"] }), {}), 200);
    const asha = await m.User.findOne({ email: "asha@test.local" });
    assert.equal(String(asha?.tuitionId), ids.tuition);
    assert.equal(asha?.role, "teacher");
  });

  test("creates a batch in the chosen tuition", async () => {
    const headers = await adminHeaders({ "x-admin-tuition": ids.tuition });
    const res = await json(await m.batches.POST(req("POST", "/api/tuition/batches", headers, { name: "JEE 11 A", program: "JEE", standard: "11th" }), {}), 200);
    assert.equal(res.batch.name, "JEE 11 A");
  });

  test("needs an admin session: the header alone does nothing", async () => {
    await json(await m.teachers.GET(req("GET", "/api/tuition/teachers", { "x-admin-tuition": ids.tuition }), {}), 401);
  });

  test("changes must come from the console's own site", async () => {
    const headers = await adminHeaders({ "x-admin-tuition": ids.tuition, origin: "https://evil.example" });
    await json(await m.teachers.POST(req("POST", "/api/tuition/teachers", headers, { name: "X", email: "x@test.local", password: "password123", subjects: [] }), {}), 403);
  });

  test("an app request with a Bearer token ignores the header", async () => {
    // A student who sends it stays a student: owner routes refuse them.
    const res = await m.students.GET(req("GET", "/api/tuition/students", { authorization: `Bearer ${tokens.kid}`, "x-admin-tuition": ids.other }), {});
    await json(res, 403);
  });

  test("a bad id or a tuition with no owner login is a 404", async () => {
    await json(await m.teachers.GET(req("GET", "/api/tuition/teachers", await adminHeaders({ "x-admin-tuition": "nope" })), {}), 404);
    await json(await m.teachers.GET(req("GET", "/api/tuition/teachers", await adminHeaders({ "x-admin-tuition": ids.noOwner })), {}), 404);
  });
});

describe("the network-wide people list", () => {
  test("filters by role and tuition, and pages", async () => {
    const headers = await adminHeaders();
    const theirs = await json(await m.adminUsers.GET(req("GET", `/api/admin/users?role=teacher&tuitionId=${ids.other}`, headers), {}), 200);
    assert.deepEqual(theirs.users.map((u: { email: string }) => u.email), ["theirs@test.local"]);
    assert.equal(theirs.total, 1);
    const paged = await json(await m.adminUsers.GET(req("GET", "/api/admin/users?limit=1&page=2", headers), {}), 200);
    assert.equal(paged.users.length, 1);
    assert.ok(paged.total >= 4);
    assert.equal(paged.pages, paged.total);
  });
});

describe("seeing a student's details", () => {
  test("the CSV export lists phones and parents' phones, safe for spreadsheets", async () => {
    const res = await m.adminExport.GET(req("GET", `/api/admin/users/export?role=student&tuitionId=${ids.tuition}`, await adminHeaders()), {});
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/csv/);
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], "starts with a BOM for Excel");
    const csv = new TextDecoder().decode(bytes);
    const [head, row] = csv.split("\r\n");
    assert.match(head, /^Name,Role,Email,Email verified,Phone,Parent's phone,Tuition/);
    assert.match(head, /,Tests taken,Average score,Best score,Last test,PYQs practised,Practice accuracy,Last practice,XP,Level,Current streak \(days\),Longest streak \(days\)$/);
    assert.match(row, /^kid,Student,kid@test.local,Yes,9876543210,'=HYPERLINK\(1\),Latur Classes/);
    assert.equal(row.split(",").length, head.split(",").length, "every column filled for a student");
    assert.equal(csv.includes("theirs@test.local"), false, "only the chosen tuition and role");
  });

  test("the export needs an admin session", async () => {
    await json(await m.adminExport.GET(req("GET", "/api/admin/users/export", {}), {}), 401);
  });

  test("the profile shows contact details and study data, and contacts can be edited", async () => {
    const headers = await adminHeaders();
    const profile = await json(await m.adminUser.GET(req("GET", `/api/admin/users/${ids.kid}`, headers), { params: { id: ids.kid } }), 200);
    assert.equal(profile.person.phone, "9876543210");
    assert.equal(profile.person.tuition.name, "Latur Classes");
    assert.equal(profile.student.tests.taken, 0);
    assert.equal(profile.student.practice.answered, 0);
    await json(await m.adminUser.PATCH(req("PATCH", `/api/admin/users/${ids.kid}`, headers, { parentPhone: "9123456780" }), { params: { id: ids.kid } }), 200);
    assert.equal((await m.User.findById(ids.kid))?.parentPhone, "9123456780");
  });
});
