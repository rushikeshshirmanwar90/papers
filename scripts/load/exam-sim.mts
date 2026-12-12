// Phase 0 of the Redis plan: N students write one test at the same time,
// the way the app does it, against a LOCAL server and database only:
//   Tests tab -> start (all within --ramp seconds) -> a heartbeat every 2 s,
//   status every 5 s, an answer every ~20 s -> submit near the end.
// It seeds its own tuition, batch, students and test, signs their tokens with
// the server's secret (no logins), and at the end prints, per endpoint, the
// latency the phones saw, the errors, and what the server says it did
// (Server-Timing, with QUEST_PERF=1: handler ms, DB operations, lock waits).
//
//   docker compose -f scripts/load/compose.yml up -d --build      (see that file)
//   npx tsx scripts/load/exam-sim.mts --students 300 --stats quest-load-web-1,quest-load-mongo-1
//
// Against `npm run dev:local` instead (a dev build: slower, for trying it out):
//   npx tsx scripts/load/exam-sim.mts --server http://localhost:3000 --mongo mongodb://127.0.0.1:27027/ \
//     --db pcmb_local --secrets-file .local-mongo/secrets.json --students 20 --minutes 1
//
// Options (defaults in brackets):
//   --students 100   --minutes 5 (writing time)   --ramp 10 (s over which they start)
//   --heartbeat 2    --status 5    --answer 20 (s between each, per student)
//   --app-2e         the app from 2026-12 (plan step 2e): heartbeat 10 s (2 s after a failed
//                    one), status poll skipped while a heartbeat answered in the last 15 s.
//                    Reports before that date used a 5 s heartbeat (--heartbeat 5).
//   --questions 60   --question-chars 600 (question text; the solution is twice that)
//   --legacy-test    a test without a roster, as the simulator seeded one before step 5d
//                    (the app gives every new test a row per student of its batches)
//   --stats a,b      docker containers to sample CPU and memory from
//   --out file.json  the full report   --keep  leave the seeded data in the database
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { SignJWT } from "jose";
import mongoose, { Types } from "mongoose";

// The app's models, loaded as the tests load them (an .mts file gets a
// TypeScript module's default export wrapped once more).
const model = async <T,>(path: string): Promise<T> => {
  const mod = (await import(path)) as { default: T | { default: T } };
  return ((mod.default as { default?: T }).default ?? mod.default) as T;
};
const Batch = await model<typeof import("../../src/models/Batch").default>("../../src/models/Batch");
const TestRoom = await model<typeof import("../../src/models/TestRoom").default>("../../src/models/TestRoom");
const Tuition = await model<typeof import("../../src/models/Tuition").default>("../../src/models/Tuition");
const User = await model<typeof import("../../src/models/User").default>("../../src/models/User");

const argv = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const count = (name: string, fallback: number) => {
  const value = Number(option(name, String(fallback)));
  if (!Number.isFinite(value) || value <= 0) throw new Error(`--${name} must be a positive number`);
  return value;
};

const server = option("server", "http://127.0.0.1:3090").replace(/\/+$/, "");
const mongoUri = option("mongo", "mongodb://127.0.0.1:27028/");
const dbName = option("db", "pcmb_load");
const LOCAL = ["localhost", "127.0.0.1"];
for (const url of [server, mongoUri]) {
  if (!LOCAL.includes(new URL(url).hostname)) {
    console.error(`Refusing ${url}: the simulator only talks to a server and database on this computer.`);
    process.exit(1);
  }
}
const secretsFile = option("secrets-file", "");
const jwtSecret = secretsFile
  ? (JSON.parse(readFileSync(secretsFile, "utf8")) as { jwtSecret: string }).jwtSecret
  : option("secret", "load-test-only-secret-0123456789abcdef");

const STUDENTS = Math.round(count("students", 100));
const WRITING_MS = count("minutes", 5) * 60_000;
const RAMP_MS = count("ramp", 10) * 1000;
const APP_2E = argv.includes("--app-2e");
const LEGACY_TEST = argv.includes("--legacy-test");
const HEARTBEAT_MS = count("heartbeat", APP_2E ? 10 : 2) * 1000;
// The app's HEARTBEAT_RETRY_MS and HEARD_WITHIN_MS (pcmb-paper exam-visibility.ts).
const HEARTBEAT_RETRY_MS = 2000;
const HEARD_WITHIN_MS = HEARTBEAT_MS + 5000;
const STATUS_MS = count("status", 5) * 1000;
const ANSWER_MS = count("answer", 20) * 1000;
const QUESTIONS = Math.round(count("questions", 60));
const QUESTION_CHARS = Math.round(count("question-chars", 600));
const REQUEST_TIMEOUT_MS = 30_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
const pick = <T,>(items: readonly T[]) => items[Math.floor(Math.random() * items.length)];
const jitter = (ms: number) => ms * (0.5 + Math.random());

// ─── Measuring ──────────────────────────────────────────────────────────────

interface Endpoint {
  ms: number[];
  serverMs: number[];
  lockMs: number[];
  db: number;
  lockTries: number;
  timed: number;
  status: Map<string, number>;
}
const endpoints = new Map<string, Endpoint>();
const errors = new Map<string, number>();

function record(name: string, status: string, ms: number, timing: string | null) {
  let e = endpoints.get(name);
  if (!e) endpoints.set(name, (e = { ms: [], serverMs: [], lockMs: [], db: 0, lockTries: 0, timed: 0, status: new Map() }));
  e.ms.push(ms);
  e.status.set(status, (e.status.get(status) ?? 0) + 1);
  if (!timing) return;
  const app = /app;dur=([\d.]+)/.exec(timing);
  const db = /db;desc=(\d+)/.exec(timing);
  const lock = /lock;dur=(\d+);desc=(\d+)/.exec(timing);
  if (app) e.serverMs.push(Number(app[1]));
  if (db) e.db += Number(db[1]);
  if (lock) {
    e.lockMs.push(Number(lock[1]));
    e.lockTries += Number(lock[2]);
  }
  e.timed += 1;
}

async function call<T = Record<string, unknown>>(name: string, method: string, path: string, token: string, body?: unknown): Promise<{ status: number; json: T | null }> {
  const started = performance.now();
  try {
    const res = await fetch(`${server}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => null)) as T | null;
    record(name, String(res.status), performance.now() - started, res.headers.get("server-timing"));
    if (res.status >= 400) {
      const key = `${name} ${res.status}: ${(json as { error?: string } | null)?.error ?? ""}`;
      errors.set(key, (errors.get(key) ?? 0) + 1);
    }
    return { status: res.status, json };
  } catch (error) {
    const kind = (error as Error).name === "TimeoutError" ? "timeout" : "network";
    record(name, kind, performance.now() - started, null);
    const key = `${name} ${kind}: ${(error as Error).message}`;
    errors.set(key, (errors.get(key) ?? 0) + 1);
    return { status: 0, json: null };
  }
}

/** `docker stats` for the named containers, sampled while the test runs. */
function sampleDocker(names: string[]) {
  const samples = new Map<string, { cpu: number[]; mem: number[] }>();
  if (!names.length) return { stop: () => samples };
  const child = spawn("docker", ["stats", "--format", "{{json .}}", ...names], { stdio: ["ignore", "pipe", "ignore"] });
  let buffer = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    for (const match of buffer.matchAll(/\{[^{}]*\}/g)) {
      try {
        const row = JSON.parse(match[0]) as { Name: string; CPUPerc: string; MemUsage: string };
        const s = samples.get(row.Name) ?? { cpu: [], mem: [] };
        s.cpu.push(parseFloat(row.CPUPerc));
        const mem = /([\d.]+)\s*([KMG]i?B)/.exec(row.MemUsage);
        if (mem) s.mem.push(Number(mem[1]) * ({ KiB: 1 / 1024, KB: 1 / 1000, MiB: 1, MB: 1, GiB: 1024, GB: 1000 }[mem[2]] ?? 1));
        samples.set(row.Name, s);
      } catch {
        // a line cut in half; the next one is whole
      }
    }
    buffer = buffer.slice(buffer.lastIndexOf("}") + 1);
  });
  return {
    stop: () => {
      child.kill();
      return samples;
    },
  };
}

// ─── Seeding ────────────────────────────────────────────────────────────────

const run = Date.now().toString(36);
const filler = (chars: number) => "Let $v = u + at$ and $s = ut + \\frac{1}{2}at^2$. ".repeat(Math.ceil(chars / 48)).slice(0, chars);

async function seed() {
  const tuition = await Tuition.create({ name: `Load test ${run}` });
  const teacher = await User.create({ email: `teacher.${run}@load.test`, name: "Load teacher", passwordHash: "x", role: "teacher", tuitionId: tuition._id, emailVerified: true });
  const batch = await Batch.create({ tuitionId: tuition._id, name: `Load ${run}`, track: "JEE", subjects: ["Physics"], teachers: [{ teacherId: teacher._id, subject: "Physics" }] });
  const students = await User.insertMany(
    Array.from({ length: STUDENTS }, (_, i) => ({
      email: `student${i}.${run}@load.test`, name: `Student ${i}`, passwordHash: "x", role: "student",
      tuitionId: tuition._id, batchId: batch._id, emailVerified: true,
    }))
  );
  const test = await TestRoom.create({
    tuitionId: tuition._id, batchId: batch._id, teacherId: teacher._id, title: `Load test ${run}`, subject: "Physics",
    questions: Array.from({ length: QUESTIONS }, (_, i) => ({
      subject: "Physics", chapter: "Kinematics", topic: "Motion", questionText: `Q${i + 1}. ${filler(QUESTION_CHARS)}`,
      optionA: "1 m/s", optionB: "2 m/s", optionC: "3 m/s", optionD: "4 m/s", correctAnswer: pick(["A", "B", "C", "D"]),
      answerType: "MCQ", explanation: filler(QUESTION_CHARS * 2), diagramUrls: [],
    })),
    marksPerQuestion: 4, negativeMarks: 1,
    // As POST /api/tests sets one: everyone in the batch allowed.
    ...(LEGACY_TEST ? {} : { accessVersion: 1, batchIds: [batch._id], audienceMode: "all", roster: students.map((s) => ({ studentId: s._id, allowed: true, started: false, request: null })) }),
    // Long enough that nobody runs out of time: submits are the students' own.
    durationMinutes: Math.ceil((WRITING_MS + RAMP_MS) / 60_000) + 5,
    opensAt: new Date(Date.now() - 60_000), closesAt: new Date(Date.now() + 3 * 3600_000),
  });
  const key = new TextEncoder().encode(jwtSecret);
  const tokens = await Promise.all(
    students.map((s) =>
      new SignJWT({ role: "student", tid: String(tuition._id), v: s.tokenVersion ?? 0 })
        .setProtectedHeader({ alg: "HS256" }).setSubject(String(s._id)).setIssuedAt().setExpirationTime("1d").sign(key)
    )
  );
  const size = await mongoose.connection.db!.collection("testrooms").aggregate([{ $match: { _id: test._id } }, { $project: { size: { $bsonSize: "$$ROOT" } } }]).next();
  return { tuitionId: tuition._id, userIds: [teacher._id, ...students.map((s) => s._id)], testId: String(test._id), tokens, testBytes: Number(size?.size ?? 0) };
}

async function cleanup(tuitionId: Types.ObjectId, userIds: Types.ObjectId[]) {
  const db = mongoose.connection.db!;
  for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) {
    if (name.startsWith("system.")) continue;
    const c = db.collection(name);
    if (name === "tuitions") await c.deleteOne({ _id: tuitionId });
    else if (name === "users") await c.deleteMany({ _id: { $in: userIds } });
    else await c.deleteMany({ $or: [{ tuitionId }, { studentId: { $in: userIds } }, { userId: { $in: userIds } }] });
  }
}

// ─── One student ────────────────────────────────────────────────────────────

const visibilityId = () => randomBytes(12).toString("hex");

interface Attempt {
  resumeVersion?: number;
  state?: string;
  answers?: { index: number; version: number }[];
}

async function student(token: string, testId: string, startAt: number, endAt: number) {
  await sleep(startAt - Date.now());
  await call("GET /tests (Tests tab)", "GET", "/tests?upcoming=1", token);
  await sleep(Math.random() * 1000);

  let attempt: Attempt | null = null;
  for (let tries = 0; tries < 5 && !attempt; tries++) {
    const { status, json } = await call<{ attempt: Attempt }>("POST start", "POST", `/tests/${testId}/start`, token, { visibility: true, answerVersions: true });
    if (status === 200 && json?.attempt) attempt = json.attempt;
    else await sleep(2000); // the app's student presses Start again
  }
  if (!attempt) return "never started";

  let resumeVersion = attempt.resumeVersion ?? 0;
  const versions = new Map((attempt.answers ?? []).map((a) => [a.index, a.version]));
  let clientId = visibilityId();
  let sequence = 0;
  let done = false;
  let heard = 0; // when a heartbeat was last answered
  const submitAt = endAt - Math.random() * Math.min(30_000, WRITING_MS / 4);
  const follow = (a: Attempt | undefined) => {
    if (!a) return;
    if ((a.resumeVersion ?? 0) > resumeVersion) {
      resumeVersion = a.resumeVersion ?? 0;
      clientId = visibilityId();
      sequence = 0;
    }
    if (a.state && a.state !== "in-progress") done = true;
  };

  const every = async (period: number, first: number, step: () => Promise<void>) => {
    await sleep(first);
    while (!done && Date.now() < submitAt) {
      const started = Date.now();
      await step();
      await sleep(Math.min(period - (Date.now() - started), submitAt - Date.now()));
    }
  };

  await Promise.all([
    (async () => {
      await sleep(Math.random() * HEARTBEAT_MS);
      while (!done && Date.now() < submitAt) {
        const started = Date.now();
        const packet = { clientId, sequence: ++sequence, resumeVersion, visible: true, observedAt: new Date().toISOString(), interruptions: [] };
        const { status, json } = await call<{ attempt: Attempt }>("POST visibility (heartbeat)", "POST", `/tests/${testId}/visibility`, token, packet);
        if (status === 200) heard = Date.now();
        follow(json?.attempt);
        // The app blocks the exam after a failed heartbeat, so it tries again sooner.
        const period = APP_2E && status !== 200 ? HEARTBEAT_RETRY_MS : HEARTBEAT_MS;
        await sleep(Math.min(period - (Date.now() - started), submitAt - Date.now()));
      }
    })(),
    every(STATUS_MS, Math.random() * STATUS_MS, async () => {
      if (APP_2E && Date.now() - heard < HEARD_WITHIN_MS) return; // the heartbeat's answer carried the status
      follow((await call<{ attempt: Attempt }>("GET status", "GET", `/tests/${testId}/status`, token)).json?.attempt ?? undefined);
    }),
    (async () => {
      let index = 0;
      await sleep(jitter(ANSWER_MS));
      while (!done && Date.now() < submitAt) {
        const update = { index, selected: pick(["A", "B", "C", "D"]), baseVersion: versions.get(index) ?? 0 };
        const { json } = await call<{ answers: { index: number; version: number }[] }>("PUT answers", "PUT", `/tests/${testId}/answers`, token, { answers: [update], resumeVersion });
        for (const a of json?.answers ?? []) versions.set(a.index, a.version);
        index = (index + 1) % QUESTIONS;
        await sleep(Math.min(jitter(ANSWER_MS), submitAt - Date.now()));
      }
    })(),
  ]);
  if (done) return "ended by the server";
  const { status } = await call("POST submit", "POST", `/tests/${testId}/submit`, token, { answers: [], resumeVersion });
  return status === 200 ? "submitted" : `submit failed (${status || "no answer"})`;
}

// ─── Run ────────────────────────────────────────────────────────────────────

const pct = (values: number[], p: number) => {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};
const ms = (n: number) => (Number.isNaN(n) ? "-" : n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${Math.round(n)}`);

await mongoose.connect(mongoUri, { dbName, maxPoolSize: 20 });
const probe = await fetch(`${server}/api/auth/me`).catch(() => null);
if (!probe) {
  console.error(`No server at ${server}. Start it first (see the top of this file).`);
  process.exit(1);
}

console.log(`Seeding ${STUDENTS} students and a ${QUESTIONS}-question test in ${dbName}…`);
const seeded = await seed();
console.log(`Test ${seeded.testId}: ${(seeded.testBytes / 1024).toFixed(0)} KB in MongoDB. ${LEGACY_TEST ? "No roster (legacy test). " : ""}Writing for ${WRITING_MS / 60_000} min, heartbeat ${HEARTBEAT_MS / 1000} s${APP_2E ? ", status only when heartbeats fail (2e)" : ""}.`);

const docker = sampleDocker(option("stats", "").split(",").filter(Boolean));
const t0 = Date.now() + 1000;
const endAt = t0 + RAMP_MS + WRITING_MS;
const progress = setInterval(() => {
  const total = [...endpoints.values()].reduce((n, e) => n + e.ms.length, 0);
  const failed = [...errors.values()].reduce((n, c) => n + c, 0);
  console.log(`  ${Math.round((Date.now() - t0) / 1000)} s: ${total} requests, ${failed} failed`);
}, 30_000);
const outcomes = await Promise.all(seeded.tokens.map((token) => student(token, seeded.testId, t0 + Math.random() * RAMP_MS, endAt)));
clearInterval(progress);
const stats = docker.stop();
const seconds = (Date.now() - t0) / 1000;

// ─── Report ─────────────────────────────────────────────────────────────────

const rows = [...endpoints].map(([name, e]) => {
  const n = e.ms.length;
  const of = (s: string) => e.status.get(s) ?? 0;
  const other = n - of("200") - of("409") - of("503") - of("timeout") - of("network");
  return {
    endpoint: name, requests: n, perSecond: +(n / seconds).toFixed(1), ok: of("200"), "409": of("409"), "503": of("503"), otherErrors: other,
    timeouts: of("timeout") + of("network"),
    p50: pct(e.ms, 50), p95: pct(e.ms, 95), p99: pct(e.ms, 99), max: pct(e.ms, 100),
    serverP50: pct(e.serverMs, 50), serverP95: pct(e.serverMs, 95),
    dbPerRequest: e.timed ? +(e.db / e.timed).toFixed(1) : null,
    lockTriesPerRequest: e.timed ? +(e.lockTries / e.timed).toFixed(2) : null,
    lockWaitP95: pct(e.lockMs, 95),
  };
});
const tally = new Map<string, number>();
for (const o of outcomes) tally.set(o, (tally.get(o) ?? 0) + 1);

console.log(`\n${STUDENTS} students, ${seconds.toFixed(0)} s. Students: ${[...tally].map(([k, v]) => `${v} ${k}`).join(", ")}\n`);
console.table(
  Object.fromEntries(rows.map((r) => [r.endpoint, {
    // Not "200" etc.: numeric keys would print first.
    "n": r.requests, "/s": r.perSecond, "ok": r.ok, "409s": r["409"], "503s": r["503"], "other": r.otherErrors, "t/o": r.timeouts,
    "p50": ms(r.p50), "p95": ms(r.p95), "p99": ms(r.p99), "max": ms(r.max),
    "srv p50": ms(r.serverP50), "srv p95": ms(r.serverP95), "db/req": r.dbPerRequest ?? "-", "lock tries": r.lockTriesPerRequest ?? "-", "lock p95": ms(r.lockWaitP95),
  }]))
);
if (!rows.some((r) => r.dbPerRequest !== null)) console.log("No Server-Timing headers: start the server with QUEST_PERF=1 for the server-side columns.");
if (errors.size) {
  console.log("Errors:");
  for (const [k, v] of [...errors].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${v} × ${k}`);
}
const machines = [...stats].map(([name, s]) => ({ name, cpuAvg: +(s.cpu.reduce((a, b) => a + b, 0) / (s.cpu.length || 1)).toFixed(0), cpuMax: Math.max(...s.cpu), memMaxMiB: Math.round(Math.max(...s.mem)) }));
for (const m of machines) console.log(`${m.name}: CPU avg ${m.cpuAvg}%, max ${m.cpuMax}% (100% = one core); memory max ${m.memMaxMiB} MiB`);

const out = option("out", "");
if (out) {
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), server, students: STUDENTS, seconds, testBytes: seeded.testBytes, options: { WRITING_MS, RAMP_MS, HEARTBEAT_MS, STATUS_MS, ANSWER_MS, QUESTIONS, APP_2E, LEGACY_TEST }, outcomes: Object.fromEntries(tally), endpoints: rows, errors: Object.fromEntries(errors), machines }, null, 2));
  console.log(`Report: ${out}`);
}

if (!argv.includes("--keep")) await cleanup(seeded.tuitionId, seeded.userIds);
await mongoose.disconnect();
