// The student web exam, server side: the login cookie and where it is accepted,
// proctoring events (recording, throttle, IP changes, a second session), the
// pause at the violation limit and the fresh window after a teacher resumes,
// a taken-over tab being refused, and the monitor's flags and risk.
// Disposable replica-set database. Run with: npm test
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { NextRequest } from "next/server";

const BASE = "http://localhost:3000";
const MIN = 60_000;
const HOUR = 60 * MIN;
const PASSWORD = "web-exam-password-1";

let mongod: MongoMemoryReplSet;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  const live = await import("@/app/api/student-web/live/[...path]/route");
  const webSession = await import("@/lib/student-web-session");
  const [session, testRoute, startRoute, answersRoute, submitRoute, eventsRoute, visibilityRoute, monitorRoute, controlRoute, studentsRoute, auth, db] = await Promise.all([
    import("@/app/api/student-web/session/route"),
    import("@/app/api/tests/[id]/route"),
    import("@/app/api/tests/[id]/start/route"),
    import("@/app/api/tests/[id]/answers/route"),
    import("@/app/api/tests/[id]/submit/route"),
    import("@/app/api/tests/[id]/events/route"),
    import("@/app/api/tests/[id]/visibility/route"),
    import("@/app/api/tests/[id]/monitor/route"),
    import("@/app/api/tests/[id]/attempt-control/route"),
    import("@/app/api/tests/route"),
    import("@/lib/auth"),
    import("@/lib/db"),
  ]);
  return {
    live, webSession, session, testRoute, startRoute, answersRoute, submitRoute, eventsRoute, visibilityRoute, monitorRoute, controlRoute, studentsRoute, auth, db,
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    Batch: (await import("@/models/Batch")).default,
    TestRoom: (await import("@/models/TestRoom")).default,
    TestAttempt: (await import("@/models/TestAttempt")).default,
  };
}

const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};

async function seed() {
  const { Tuition, User, Batch, auth } = m;
  const tuition = await Tuition.create({ name: "Tuition A" });
  const passwordHash = await auth.hashPassword(PASSWORD);
  const user = (email: string, role: string, extra: Record<string, unknown> = {}) => User.create({ email, name: email, passwordHash, role, tuitionId: tuition._id, emailVerified: true, ...extra });
  const teacher = await user("teacher@test.local", "teacher");
  const owner = await user("owner@test.local", "tuition");
  const batch = await Batch.create({ tuitionId: tuition._id, name: "11 JEE", track: "JEE", subjects: ["Physics"], teachers: [{ teacherId: teacher._id, subject: "Physics" }] });
  for (const key of ["s1", "s2", "s3", "s4", "s5", "s6", "s7"]) {
    const u = await user(`${key}@test.local`, "student", { batchId: batch._id });
    tokens[key] = await auth.signToken((await User.findById(u._id))!);
    ids[key] = String(u._id);
  }
  await user("fresh@test.local", "student", { batchId: batch._id, mustChangePassword: true });
  tokens.teacher = await auth.signToken(teacher);
  tokens.owner = await auth.signToken(owner);
  ids.batch = String(batch._id);
  ids.teacher = String(teacher._id);
  ids.tuition = String(tuition._id);
}

async function room() {
  const q = (word: string, correctAnswer: string) => ({ subject: "Physics", questionText: `Question ${word}`, optionA: "1", optionB: "2", optionC: "3", optionD: "4", correctAnswer, explanation: `Solution ${word}` });
  const doc = await m.TestRoom.create({
    tuitionId: ids.tuition, batchId: ids.batch, teacherId: ids.teacher, title: "Web test", subject: "Physics",
    questions: [q("One", "A"), q("Two", "B"), q("Three", "C")], marksPerQuestion: 4, negativeMarks: 1, durationMinutes: 60,
    opensAt: new Date(Date.now() - HOUR), closesAt: new Date(Date.now() + 5 * HOUR),
  });
  return String(doc._id);
}

type Opts = { cookie?: string; web?: boolean; origin?: string | null; client?: string; ip?: string; bearer?: string };
function req(method: string, path: string, body: unknown, o: Opts) {
  const headers: Record<string, string> = { "content-type": "application/json", host: "localhost:3000" };
  if (o.bearer) headers.authorization = `Bearer ${o.bearer}`;
  if (o.cookie) headers.cookie = o.cookie;
  if (o.web) headers["x-pcmb-student"] = "1";
  if (o.origin !== null) headers.origin = o.origin ?? BASE;
  if (o.client) headers["x-exam-client"] = o.client;
  if (o.ip) headers["x-forwarded-for"] = o.ip;
  return new NextRequest(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}
const app = (who: string): Opts => ({ bearer: tokens[who], origin: null });
const web = (who: string, extra: Opts = {}): Opts => ({ cookie: `pcmb_student=${tokens[who]}`, web: true, ...extra });

async function json(res: Response, status: number) {
  const body = await res.json();
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(body)}`);
  return body;
}

const start = async (id: string, o: Opts, status = 200) => json(await m.startRoute.POST(req("POST", `/api/tests/${id}/start`, { visibility: true, answerVersions: true }, o), { params: { id } }), status);
const event = async (id: string, body: Record<string, unknown>, o: Opts, status = 200) => json(await m.eventsRoute.POST(req("POST", `/api/tests/${id}/events`, body, o), { params: { id } }), status);
const save = async (id: string, answers: unknown, o: Opts, status = 200) => json(await m.answersRoute.PUT(req("PUT", `/api/tests/${id}/answers`, { answers, resumeVersion: 0 }, o), { params: { id } }), status);
const submit = async (id: string, o: Opts, status = 200) => json(await m.submitRoute.POST(req("POST", `/api/tests/${id}/submit`, { resumeVersion: 0 }, o), { params: { id } }), status);
const beat = async (id: string, clientId: string, sequence: number, o: Opts, status = 200, extra: Record<string, unknown> = {}) =>
  json(await m.visibilityRoute.POST(req("POST", `/api/tests/${id}/visibility`, { clientId, sequence, resumeVersion: 0, visible: true, observedAt: new Date().toISOString(), interruptions: [], ...extra }, o), { params: { id } }), status);
const control = async (id: string, who: string, action: string) => {
  const suspendedAt = (await stored(id, who))?.suspendedAt?.toISOString();
  return json(await m.controlRoute.POST(req("POST", `/api/tests/${id}/attempt-control`, { studentId: ids[who], action, requestId: randomUUID(), suspendedAt }, app("teacher")), { params: { id } }), 200);
};
const monitor = async (id: string) => json(await m.monitorRoute.GET(req("GET", `/api/tests/${id}/monitor`, undefined, app("teacher")), { params: { id } }), 200);
const stored = (id: string, who: string) => m.TestAttempt.findOne({ testId: id, studentId: ids[who] }).lean<{ suspendedAt: Date | null; endedReason: string | null; resumeVersion?: number; integrity?: { flags: Record<string, number>; events: { type: string }[]; ipAddresses: string[]; tab?: string; window: { resumeVersion: number; violations: number } } }>();
const login = (body: unknown, origin: string | null = BASE) => m.session.POST(req("POST", "/api/student-web/session", body, { origin }));

before(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "web_exam";
  process.env.JWT_SECRET = "web-exam-test-jwt-secret-0123456789abcdef";
  m = await load();
  await m.db.connectDB();
  await m.TestAttempt.init();
  await seed();
});

after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await mongod?.stop();
});

describe("web login", () => {
  test("a student logs in and gets an httpOnly, same-site cookie", async () => {
    const res = await login({ email: "s1@test.local", password: PASSWORD });
    const body = await json(res, 200);
    assert.equal(body.user.email, "s1@test.local");
    const cookie = res.headers.get("set-cookie") ?? "";
    assert.match(cookie, /^pcmb_student=/);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=strict/i);
  });

  test("teachers, tuition owners, a wrong password, another site and a password still to change are refused", async () => {
    await json(await login({ email: "teacher@test.local", password: PASSWORD }), 403);
    await json(await login({ email: "owner@test.local", password: PASSWORD }), 403);
    await json(await login({ email: "s1@test.local", password: "wrong-password" }), 401);
    await json(await login({ email: "s1@test.local", password: PASSWORD }, "https://evil.example"), 403);
    await json(await login({ email: "s1@test.local", password: PASSWORD }, null), 403);
    await json(await login({ email: "fresh@test.local", password: PASSWORD }), 403);
  });

  test("the cookie counts only with the exam page's header, and changes need this site's origin", async () => {
    const id = await room();
    const view = (o: Opts) => m.testRoute.GET(req("GET", `/api/tests/${id}`, undefined, o), { params: { id } });
    await json(await view(web("s1")), 200);
    await json(await view({ cookie: `pcmb_student=${tokens.s1}`, origin: null }), 401); // no header
    await json(await view({ cookie: `pcmb_tuition=${tokens.s1}`, web: true }), 401); // wrong cookie
    await start(id, web("s1", { origin: "https://evil.example" }), 403);
    await start(id, web("s1", { origin: null }), 403);
    await start(id, web("s1"), 200);
  });

  test("a tuition owner's or teacher's token in the student cookie is refused", async () => {
    const id = await room();
    await json(await m.testRoute.GET(req("GET", `/api/tests/${id}`, undefined, web("owner")), { params: { id } }), 401);
    await json(await m.testRoute.GET(req("GET", `/api/tests/${id}`, undefined, web("teacher")), { params: { id } }), 401);
  });

  test("the student cookie does not open the tuition console's routes", async () => {
    // The console reads its own cookie only; the student cookie is ignored there.
    await json(await m.studentsRoute.GET(req("GET", "/api/tests", undefined, { cookie: `pcmb_student=${tokens.s1}`, origin: null }), {}), 401);
  });
});

describe("my tests", () => {
  test("after logging in on the web, a student's list has the open test, and it opens", async () => {
    const id = await room();
    const res = await login({ email: "s1@test.local", password: PASSWORD });
    await json(res, 200);
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
    const o: Opts = { cookie, web: true, origin: null };
    const me = await json(await m.session.GET(req("GET", "/api/student-web/session", undefined, o)), 200);
    assert.equal(me.user.id, ids.s1);
    const list = await json(await m.studentsRoute.GET(req("GET", "/api/tests?upcoming=1", undefined, o), {}), 200);
    const mine = (list.tests as { id: string; status: string }[]).find((t) => t.id === id);
    assert.ok(mine, `the open test is listed: ${JSON.stringify(list.tests.map((t: { id: string; status: string }) => [t.id, t.status]))}`);
    assert.equal(mine.status, "open");
    await json(await m.testRoute.GET(req("GET", `/api/tests/${id}`, undefined, o), { params: { id } }), 200);
  });
});

describe("my tests: when a test can be started", () => {
  test("a current test can be started after its last full-length start time (the web page no longer blocks it)", async () => {
    // Opened 50 minutes ago, closes in 20: lastStartAt (closes minus 60 min) is already past.
    const id = await room();
    await m.TestRoom.updateOne({ _id: id }, {
      // As the app creates tests today: access version 1, the batch's students on the roster.
      accessVersion: 1, audienceMode: "all", batchIds: [ids.batch],
      roster: [{ studentId: ids.s1, allowed: true, started: false, request: null }],
      opensAt: new Date(Date.now() - 50 * MIN), closesAt: new Date(Date.now() + 20 * MIN),
    });
    const list = await json(await m.studentsRoute.GET(req("GET", "/api/tests?upcoming=1", undefined, web("s1", { origin: null })), {}), 200);
    const listed = (list.tests as { id: string; status: string; lastStartAt: string }[]).find((t) => t.id === id)!;
    assert.equal(listed.status, "open");
    assert.ok(new Date(listed.lastStartAt).getTime() < Date.now(), "last full-length start has passed");
    const started = await start(id, web("s1"));
    assert.equal(started.attempt.state, "in-progress");
    const left = new Date(started.attempt.deadline).getTime() - Date.now();
    assert.ok(left <= 20 * MIN + 1000, "the time limit ends when the test closes");
  });

  test("statusAt follows the clock, keeps a teacher-ended test closed, and treats pending resolution as open", async () => {
    const { statusAt } = await import("@/lib/exam-client/format");
    const now = Date.now();
    const at = (ms: number) => new Date(now + ms).toISOString();
    assert.equal(statusAt({ opensAt: at(-1000), closesAt: at(HOUR), status: "scheduled" }, now), "open", "opened since the list loaded");
    assert.equal(statusAt({ opensAt: at(MIN), closesAt: at(HOUR), status: "scheduled" }, now), "scheduled");
    assert.equal(statusAt({ opensAt: at(-HOUR), closesAt: at(-1000), status: "open" }, now), "closed", "closed since the list loaded");
    assert.equal(statusAt({ opensAt: at(-HOUR), closesAt: at(HOUR), status: "closed" }, now), "closed", "ended by the teacher");
    assert.equal(statusAt({ opensAt: at(-HOUR), closesAt: at(-1000), status: "open", pendingResolution: true }, now), "open");
    assert.equal(statusAt({ opensAt: at(-HOUR), closesAt: null, status: "open" }, now), "open", "no closing time");
  });
});

describe("proctoring events", () => {
  test("events are recorded with flags; a repeat within 1.5 s is ignored; unknown types are refused", async () => {
    const id = await room();
    await start(id, web("s2"));
    const out = await event(id, { type: "copy", detail: "Copy blocked" }, web("s2", { ip: "10.0.0.1" }));
    assert.equal(out.attempt.integrity.violations, 0, "copy is recorded, not a violation");
    await event(id, { type: "tab_switch" }, web("s2", { ip: "10.0.0.1" }));
    const again = await event(id, { type: "tab_switch" }, web("s2", { ip: "10.0.0.1" }));
    assert.equal(again.attempt.integrity.violations, 1, "throttled repeat not counted");
    assert.equal(again.attempt.integrity.maxViolations, 5);
    await event(id, { type: "multiple_sessions" }, web("s2"), 400);
    await event(id, { type: "nonsense" }, web("s2"), 400);
    await event(id, { type: "session", tab: "bad tab!" }, web("s2"), 400);
    const a = await stored(id, "s2");
    assert.deepEqual(a!.integrity!.flags, { copy: 1, tab_switch: 1 });
  });

  test("a new IP address during the attempt is flagged", async () => {
    const id = await room();
    await start(id, web("s3"));
    await event(id, { type: "copy" }, web("s3", { ip: "10.0.0.1" }));
    await event(id, { type: "print" }, web("s3", { ip: "10.0.0.9, 172.16.0.1" }));
    const a = await stored(id, "s3");
    assert.equal(a!.integrity!.flags.ip_change, 1);
    assert.deepEqual(a!.integrity!.ipAddresses, ["10.0.0.1", "10.0.0.9"]);
  });

  test("a second tab is flagged when the first still has the test on screen; a reload of the same tab is not", async () => {
    const id = await room();
    await start(id, web("s4"));
    await event(id, { type: "session", tab: "tab_first_000001" }, web("s4"));
    await beat(id, "client-first-0000001", 1, web("s4"));
    await event(id, { type: "session", tab: "tab_first_000001" }, web("s4")); // reload
    assert.equal((await stored(id, "s4"))!.integrity!.flags.multiple_sessions, undefined);
    await event(id, { type: "session", tab: "tab_second_00001" }, web("s4"));
    const a = await stored(id, "s4");
    assert.equal(a!.integrity!.flags.multiple_sessions, 1);
    assert.equal(a!.integrity!.tab, "tab_second_00001");
  });
});

describe("the violation limit", () => {
  test("the fifth violation pauses the attempt for the teacher; a resume gives a fresh window of five", async () => {
    const id = await room();
    await start(id, web("s5"));
    const types = ["tab_switch", "focus_lost", "fullscreen_exit", "paste", "devtools"];
    let last: { attempt: { state: string; integrity: { violations: number } } } | null = null;
    for (const type of types) last = await event(id, { type }, web("s5"));
    assert.equal(last!.attempt.state, "suspended");
    assert.equal(last!.attempt.integrity.violations, 5);
    const paused = await stored(id, "s5");
    assert.ok(paused!.suspendedAt);
    assert.equal(paused!.endedReason, "violation");
    // While paused, nothing more is counted.
    await event(id, { type: "tab_switch" }, web("s5"));
    assert.equal((await stored(id, "s5"))!.integrity!.window.violations, 5);

    await control(id, "s5", "resume");
    await new Promise((r) => setTimeout(r, 1600)); // past the 1.5 s repeat throttle
    const out = await event(id, { type: "paste", resumeVersion: 1 }, web("s5"));
    assert.equal(out.attempt.state, "in-progress");
    assert.equal(out.attempt.integrity.violations, 1, "a fresh window after the resume");
    // A report sent before the resume belongs to the paused session.
    const stale = await event(id, { type: "devtools", resumeVersion: 0 }, web("s5"));
    assert.equal(stale.attempt.integrity.violations, 1);
  });
});

describe("one place at a time", () => {
  test("a tab whose lease was taken is refused when it saves, reports or submits; the new one carries on", async () => {
    const id = await room();
    await start(id, web("s6"));
    await beat(id, "client-old-00000001", 1, web("s6"));
    await save(id, [{ index: 0, selected: "A", baseVersion: 0 }], web("s6", { client: "client-old-00000001" }));
    // The app (or another tab) opens the same attempt.
    await beat(id, "client-new-00000001", 1, app("s6"));
    const taken = await beat(id, "client-old-00000001", 2, web("s6"), 409);
    assert.equal(taken.code, "session_taken");
    assert.equal((await save(id, [{ index: 1, selected: "B", baseVersion: 0 }], web("s6", { client: "client-old-00000001" }), 409)).code, "session_taken");
    assert.equal((await event(id, { type: "copy" }, web("s6", { client: "client-old-00000001" }), 409)).code, "session_taken");
    assert.equal((await submit(id, web("s6", { client: "client-old-00000001" }), 409)).code, "session_taken");
    // "Continue here": a new client takes it back.
    await beat(id, "client-again-000001", 1, web("s6"));
    await save(id, [{ index: 1, selected: "B", baseVersion: 0 }], web("s6", { client: "client-again-000001" }));
    const done = await submit(id, web("s6", { client: "client-again-000001" }));
    assert.equal(done.attempt.state, "submitted");
  });
});

describe("monitor", () => {
  test("rows carry the flags and a risk level", async () => {
    const id = await room();
    await start(id, web("s7"));
    await event(id, { type: "tab_switch" }, web("s7"));
    await event(id, { type: "copy" }, web("s7"));
    const rows = (await monitor(id)).students as { student: { id: string }; flags?: Record<string, number>; risk?: string }[];
    const row = rows.find((r) => r.student.id === ids.s7)!;
    assert.deepEqual(row.flags, { tab_switch: 1, copy: 1 });
    assert.equal(row.risk, "medium", "weights: tab switch 2 + copy 1");
    const untouched = rows.find((r) => r.student.id === ids.s1)!;
    assert.equal(untouched.risk ?? "clean", "clean");
  });
});

describe("development: the web exam through the live server (STUDENT_WEB_LIVE_API)", () => {
  // A stand-in for the live server: the app's login, me and test routes, nothing else.
  const seen: { path: string; auth: string | undefined; method: string; body: string }[] = [];
  const liveToken = "header.eyJyb2xlIjoic3R1ZGVudCJ9.sig"; // not signed with this server's secret
  let stub: ReturnType<typeof createServer>;
  let origin = "";
  const read = (r: IncomingMessage) => new Promise<string>((done) => { let b = ""; r.on("data", (c) => (b += c)); r.on("end", () => done(b)); });
  const user = (role: string, extra: Record<string, unknown> = {}) => ({ id: "u1", email: "live@test.local", name: "Live Student", role, tuition: { id: "t1", name: "Live Tuition" }, mustChangePassword: false, ...extra });

  before(async () => {
    stub = createServer(async (r, res) => {
      const body = await read(r);
      seen.push({ path: r.url ?? "", auth: r.headers.authorization, method: r.method ?? "", body });
      const send = (status: number, data: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
      if (r.url === "/api/auth/login") {
        const { email: who, password } = JSON.parse(body || "{}");
        if (password !== "right") return send(401, { error: "Wrong email or password." });
        return send(200, { token: liveToken, user: who === "teacher@live.local" ? user("teacher") : user("student") });
      }
      if (r.headers.authorization !== `Bearer ${liveToken}`) return send(401, { error: "Log in to continue." });
      if (r.url === "/api/auth/me") return send(200, { user: user("student") });
      if (r.url === "/api/tests?upcoming=1") return send(200, { tests: [{ id: "6b0500000000000000000009", title: "Live now", status: "open" }] });
      if (r.url === "/api/tests/6b0500000000000000000009") return send(200, { questions: [{ index: 0, diagramUrls: ["/quest-uploads/a.png", "https://cdn.example/b.png"], optionDiagramUrls: { A: ["/quest-uploads/c.png"] }, questionText: "/not/a/figure" }] });
      if (r.url === "/api/tests/6b0500000000000000000009/answers" && r.method === "PUT") return send(200, { saved: 1, answers: [] });
      return send(404, { error: "Not found." });
    });
    await new Promise<void>((done) => stub.listen(0, "127.0.0.1", done));
    origin = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
    process.env.STUDENT_WEB_LIVE_API = origin;
  });
  after(async () => {
    delete process.env.STUDENT_WEB_LIVE_API;
    await new Promise((done) => stub.close(done));
  });

  const liveCall = (method: string, path: string, o: Opts, body?: unknown) => {
    const segments = path.split("?")[0].split("/").filter(Boolean);
    return m.live[method as "GET"](req(method, `/api/student-web/live/${path}`, body, o), { params: { path: segments } });
  };
  const liveWeb = (extra: Opts = {}): Opts => ({ cookie: `pcmb_student=${liveToken}`, web: true, origin: null, ...extra });

  test("logging in is checked by the live server; its token goes in the cookie and the page is told", async () => {
    const res = await login({ email: "s@live.local", password: "right" });
    const body = await json(res, 200);
    assert.equal(body.liveServer, origin);
    assert.equal(body.user.role, "student");
    assert.match(res.headers.get("set-cookie") ?? "", new RegExp(`^pcmb_student=${liveToken.replace(/\./g, "\\.")};`));
    await json(await login({ email: "s@live.local", password: "wrong" }), 401);
    await json(await login({ email: "teacher@live.local", password: "right" }), 403);
    await json(await login({ email: "s@live.local", password: "right" }, "https://evil.example"), 403);
    const me = await json(await m.session.GET(req("GET", "/api/student-web/session", undefined, liveWeb())), 200);
    assert.equal(me.liveServer, origin);
    await json(await m.session.GET(req("GET", "/api/student-web/session", undefined, { ...liveWeb(), web: false })), 401);
  });

  test("the page's test calls reach the live server with the student's login; figures load from it", async () => {
    const list = await json(await liveCall("GET", "tests?upcoming=1", liveWeb()), 200);
    assert.equal(list.tests[0].title, "Live now");
    assert.equal(seen.at(-1)!.auth, `Bearer ${liveToken}`);
    const one = await json(await liveCall("GET", "tests/6b0500000000000000000009", liveWeb()), 200);
    assert.deepEqual(one.questions[0].diagramUrls, [`${origin}/quest-uploads/a.png`, "https://cdn.example/b.png"]);
    assert.deepEqual(one.questions[0].optionDiagramUrls.A, [`${origin}/quest-uploads/c.png`]);
    assert.equal(one.questions[0].questionText, "/not/a/figure", "only figure fields change");
    await json(await liveCall("PUT", "tests/6b0500000000000000000009/answers", liveWeb({ origin: BASE }), { answers: [] }), 200);
    assert.equal(seen.at(-1)!.body, JSON.stringify({ answers: [] }));
  });

  test("only the exam page's own calls are passed on", async () => {
    await json(await liveCall("GET", "tests", { ...liveWeb(), web: false }), 401);
    await json(await liveCall("GET", "tests", { web: true, origin: null }), 401);
    await json(await liveCall("PUT", "tests/6b0500000000000000000009/answers", liveWeb({ origin: "https://evil.example" }), { answers: [] }), 403);
    for (const path of ["auth/me", "tuition/students", "tests/6b0500000000000000000009/monitor", "tests/../auth/me"]) {
      await json(await liveCall("GET", path, liveWeb()), 404);
    }
  });

  test("the student pages accept the live server's login (it checks the signature itself)", async () => {
    assert.equal(await m.webSession.looksLikeStudentSession(liveToken), true);
    assert.equal(await m.webSession.looksLikeStudentSession("header.eyJyb2xlIjoidGVhY2hlciJ9.sig"), false);
  });

  test("without the setting, the pass-through doesn't exist and logins are this server's", async () => {
    const saved = process.env.STUDENT_WEB_LIVE_API;
    delete process.env.STUDENT_WEB_LIVE_API;
    try {
      await json(await liveCall("GET", "tests", liveWeb()), 404);
      assert.equal(await m.webSession.looksLikeStudentSession(liveToken), false);
      const body = await json(await login({ email: "s1@test.local", password: PASSWORD }), 200);
      assert.equal(body.liveServer, null);
    } finally {
      process.env.STUDENT_WEB_LIVE_API = saved;
    }
  });
});
