// Redis/BullMQ step 2: emails and phone notifications through the mail and
// push queues (lib/mail-jobs.ts, lib/push.ts).
//
// The sealing and the push worker's resume/receipts logic need nothing. The
// rest runs a real worker against a real Redis (TEST_REDIS_URL, e.g.
// `docker run --rm -p 6390:6379 redis:7.4-alpine` then
// TEST_REDIS_URL=redis://127.0.0.1:6390) and a throwaway MongoDB; it is
// skipped without TEST_REDIS_URL. Email goes to nodemailer's jsonTransport,
// Expo is a stub: nothing leaves the machine.
// Run with: TEST_REDIS_URL=redis://127.0.0.1:6390 npx tsx --test tests/mail-push-queues.test.ts
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import bcrypt from "bcryptjs";
import type { Job } from "bullmq";
import { Worker } from "bullmq";
import Redis from "ioredis";
import { MongoMemoryServer } from "mongodb-memory-server";
import nodemailer from "nodemailer";

const url = process.env.TEST_REDIS_URL;
const skipRedis = url ? false : "set TEST_REDIS_URL to run against a real Redis";
const prefix = `quest-test-${process.pid}-${Date.now()}`;
const PASSWORD = "Initial-Pass-4821";

let mongod: MongoMemoryServer;
let admin: Redis | undefined;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    seal: await import("@/lib/infra/seal"),
    queues: await import("@/lib/infra/queues"),
    redis: await import("@/lib/infra/redis"),
    presence: await import("@/lib/infra/presence"),
    registry: await import("@/worker/registry"),
    mailer: await import("@/lib/mailer"),
    mailJobs: await import("@/lib/mail-jobs"),
    push: await import("@/lib/push"),
    codes: await import("@/lib/email-codes"),
    auth: await import("@/lib/auth"),
    db: await import("@/lib/db"),
    User: (await import("@/models/User")).default,
    EmailCode: (await import("@/models/EmailCode")).default,
  };
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "mail_push_queues_test";
  process.env.JWT_SECRET = "test-secret-at-least-32-chars-long!!";
  process.env.SMTP_USER = "sender@test.local";
  process.env.SMTP_PASS = "unused";
  for (const name of Object.keys(process.env)) if (name.startsWith("REDIS_") || name === "QUEUES_DISABLED") delete process.env[name];
  if (url) {
    process.env.REDIS_URL = url;
    process.env.REDIS_PREFIX = prefix;
    admin = new Redis(url);
  }
  m = await load();
  await m.db.connectDB();
});

after(async () => {
  m.mailer.setMailTransport(null);
  await m.queues.closeQueues();
  await m.redis.closeRedis();
  if (admin) {
    const keys = await admin.keys(`${prefix}:*`);
    if (keys.length) await admin.del(...keys);
    await admin.quit();
  }
  await (await import("mongoose")).default.disconnect();
  await mongod.stop();
});

let n = 0;
const newStudent = async (fields: Record<string, unknown> = {}) =>
  m.User.create({
    email: `student${++n}@test.local`,
    passwordHash: await m.auth.hashPassword("old-password-1"),
    role: "student",
    name: `Student ${n}`,
    active: true,
    emailVerified: true,
    program: "NEET",
    track: "NEET",
    standard: "11th",
    accountStatus: "invited",
    invitationStatus: "pending_send",
    ...fields,
  });

/** Waits up to 10 s for the condition. */
async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail("timed out waiting");
}

const welcome = (to: string) => m.mailer.studentWelcomeEmail({ studentName: "S", tuitionName: "T", email: to, password: PASSWORD, batchStatus: "pending" });

/** Captures every email instead of sending it. */
function captureMail() {
  const sent: { to: string; text: string }[] = [];
  const json = nodemailer.createTransport({ jsonTransport: true });
  m.mailer.setMailTransport({
    sendMail: async (mail: { to: string; text: string }) => {
      sent.push({ to: mail.to, text: mail.text });
      return json.sendMail(mail);
    },
  } as unknown as ReturnType<typeof nodemailer.createTransport>);
  return sent;
}

/** An SMTP server that refuses for good (550: no such mailbox). */
function refuseMail() {
  m.mailer.setMailTransport({
    sendMail: async () => {
      throw Object.assign(new Error("550 5.1.1 No such user"), { responseCode: 550 });
    },
  } as unknown as ReturnType<typeof nodemailer.createTransport>);
}

describe("sealed job data", () => {
  test("round trips, and a changed or foreign box is refused", () => {
    const box = m.seal.seal({ password: PASSWORD });
    assert.ok(!JSON.stringify(box).includes(PASSWORD));
    assert.deepEqual(m.seal.unseal(box), { password: PASSWORD });
    assert.notEqual(m.seal.seal({ password: PASSWORD }).data, box.data, "a fresh IV each time");
    const flipped = Buffer.from(box.data, "base64");
    flipped[0] ^= 1;
    assert.throws(() => m.seal.unseal({ ...box, data: flipped.toString("base64") }));
    const old = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "another-secret-at-least-32-chars-long";
    try {
      assert.throws(() => m.seal.unseal(box));
    } finally {
      process.env.JWT_SECRET = old;
    }
  });
});

describe("push worker", () => {
  const realFetch = globalThis.fetch;
  after(() => void (globalThis.fetch = realFetch));

  test("a retry sends only to the phones not reached yet, and stored phones aren't looked up again", async () => {
    const tokens = Array.from({ length: 250 }, (_, i) => `ExponentPushToken[t${i}]`);
    const calls: string[][] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const batch = (JSON.parse(String(init?.body)) as { to: string }[]).map((x) => x.to);
      calls.push(batch);
      return new Response(JSON.stringify({ data: batch.map((to) => ({ status: "ok", id: `id-${to}` })) }));
    }) as typeof fetch;
    const saved: unknown[] = [];
    const job = { id: "j1", updateData: async (d: unknown) => void saved.push(d) } as unknown as Job;
    const out = await m.push.PUSH_HANDLERS.users({ userIds: [], message: { title: "t", body: "b" }, tokens, sent: 100, tickets: [] }, job);
    assert.deepEqual(calls.map((c) => c.length), [100, 50], "the first 100 were sent by the try that failed");
    assert.equal(calls[0][0], "ExponentPushToken[t100]");
    assert.equal((saved.at(-1) as { sent: number }).sent, 300);
    assert.equal(out.accepted, 150);
  });

  test("Expo refusing a call is retried, unless retrying can't help", async () => {
    const job = { id: "j2", updateData: async () => {} } as unknown as Job;
    const data = { userIds: [], message: { title: "t", body: "b" }, tokens: ["ExponentPushToken[a]"] };
    globalThis.fetch = (async () => new Response("busy", { status: 503 })) as typeof fetch;
    await assert.rejects(m.push.PUSH_HANDLERS.users(data, job), (e: Error) => e.name === "Error" && /503/.test(e.message));
    globalThis.fetch = (async () => new Response("bad", { status: 400 })) as typeof fetch;
    await assert.rejects(m.push.PUSH_HANDLERS.users(data, job), (e: Error) => e.name === "UnrecoverableError");
  });

  test("receipts forget phones the app was removed from, and nothing else", async () => {
    const gone = await newStudent({ pushTokens: [{ token: "ExponentPushToken[gone]" }, { token: "ExponentPushToken[kept]" }] });
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ data: { r1: { status: "error", details: { error: "DeviceNotRegistered" } }, r2: { status: "ok" }, r3: { status: "error", details: { error: "MessageRateExceeded" } } } }))) as typeof fetch;
    const out = await m.push.PUSH_HANDLERS.receipts({ tickets: [["r1", "ExponentPushToken[gone]"], ["r2", "ExponentPushToken[kept]"], ["r3", "ExponentPushToken[kept]"]] });
    assert.equal(out.removed, 1);
    assert.deepEqual(out.other, { MessageRateExceeded: 1 });
    const after = await m.User.findById(gone._id).select("+pushTokens");
    assert.deepEqual(after!.pushTokens.map((t: { token: string }) => t.token), ["ExponentPushToken[kept]"]);
  });
});

describe("mail and push through a real worker", { skip: skipRedis }, () => {
  let mail: Worker;
  let push: Worker;
  const realFetch = globalThis.fetch;

  const startWorkers = () => {
    const opts = { connection: { url: url!, maxRetriesPerRequest: null }, prefix: m.queues.queuePrefix() };
    mail = new Worker("mail", m.registry.processorFor("mail"), opts);
    push = new Worker("push", m.registry.processorFor("push"), opts);
  };
  const announce = async (queues: string[]) => {
    const note = { id: "test-worker", queues, heavyHeld: [], live: null, startedAt: new Date().toISOString(), at: new Date().toISOString() };
    await admin!.set(m.presence.presenceKey("test-worker"), JSON.stringify(note), "EX", 30);
    m.presence.forgetWorkers();
  };
  const finished = async (queue: "mail" | "push", id: string) => {
    const outcome = await m.queues.waitForJob(queue, id, 10_000);
    assert.ok(outcome.state === "completed" || outcome.state === "failed" || outcome.state === "missing", `job ${id} still ${outcome.state}`);
    return outcome;
  };

  before(async () => {
    await announce(["mail", "push"]);
  });
  after(async () => {
    globalThis.fetch = realFetch;
    await Promise.all([mail?.close(), push?.close()]);
  });

  test("with no worker running the queue, an email is sent in the request even though Redis is up", async () => {
    await admin!.del(m.presence.presenceKey("test-worker"));
    m.presence.forgetWorkers();
    const sent = captureMail();
    const student = await newStudent();
    const out = await m.mailJobs.sendWelcome(String(student._id), welcome(student.email));
    assert.equal(out.emailStatus, "sent");
    assert.equal(sent.length, 1);
    assert.equal((await m.User.findById(student._id))!.invitationStatus, "sent");
    await announce(["mail", "push"]);
  });

  test("a welcome email is queued sealed (no password in Redis), then sent by the worker", async () => {
    const sent = captureMail();
    const student = await newStudent();
    const out = await m.mailJobs.sendWelcome(String(student._id), welcome(student.email));
    assert.deepEqual(out, { emailSent: true, emailStatus: "queued", emailError: null }, "older app builds see emailSent: true");
    assert.equal(sent.length, 0, "not sent in the request");
    // Nothing is running the queue yet: the job waits in Redis, sealed.
    const raw = await admin!.hgetall(`${m.queues.queuePrefix()}:mail:welcome-${student._id}`);
    assert.ok(raw.data, "the job is in Redis");
    assert.ok(!raw.data.includes(PASSWORD) && !raw.data.includes(student.email), "the email (password and address) is sealed");
    assert.equal((await m.User.findById(student._id))!.invitationStatus, "pending_send");

    startWorkers();
    assert.equal((await finished("mail", `welcome-${student._id}`)).state, "missing", "a sent email's job is removed at once");
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, new RegExp(PASSWORD));
    assert.equal((await m.User.findById(student._id))!.invitationStatus, "sent");
  });

  test("a welcome email refused for good marks the invitation send_failed after one try", async () => {
    refuseMail();
    const student = await newStudent();
    assert.equal((await m.mailJobs.sendWelcome(String(student._id), welcome(student.email))).emailStatus, "queued");
    const outcome = await finished("mail", `welcome-${student._id}`);
    assert.equal(outcome.state, "failed");
    assert.match(outcome.failedReason ?? "", /No such user/);
    assert.equal((await m.User.findById(student._id))!.invitationStatus, "send_failed");
  });

  test("a queued invitation changes the password only once its email is sent", async () => {
    const sent = captureMail();
    const student = await newStudent({ invitationStatus: "sent" });
    const before = student.tokenVersion;
    const out = await m.mailJobs.sendInvitation(student, welcome(student.email), PASSWORD);
    assert.equal(out.emailStatus, "queued");
    assert.equal(student.invitationStatus, "pending_send", "shown as Awaiting Send meanwhile");
    await until(async () => (await m.User.findById(student._id))!.invitationStatus === "sent");
    const after = await m.User.findById(student._id).select("+passwordHash");
    assert.equal(sent.length, 1);
    assert.equal(after!.invitationStatus, "sent");
    assert.ok(await bcrypt.compare(PASSWORD, after!.passwordHash), "the new password works");
    assert.equal(after!.tokenVersion, before + 1, "old logins end");
    assert.equal(after!.mustChangePassword, true);
  });

  test("a failed invitation leaves the previous password working", async () => {
    refuseMail();
    const student = await newStudent();
    const oldHash = (await m.User.findById(student._id).select("+passwordHash"))!.passwordHash;
    assert.equal((await m.mailJobs.sendInvitation(student, welcome(student.email), PASSWORD)).emailStatus, "queued");
    await until(async () => (await m.User.findById(student._id))!.invitationStatus === "send_failed");
    const after = await m.User.findById(student._id).select("+passwordHash");
    assert.equal(after!.passwordHash, oldHash);
    assert.equal(after!.invitationStatus, "send_failed");
  });

  test("a code that can't be sent has its row removed, so another can be asked for at once", async () => {
    refuseMail();
    await m.codes.sendCode("coder@test.local", "Coder", "verify-email");
    const row = await m.EmailCode.findOne({ email: "coder@test.local" });
    assert.ok(row, "the row exists while the email is queued");
    const outcome = await finished("mail", `code-${row!._id}`);
    assert.equal(outcome.state, "failed");
    assert.equal(await m.EmailCode.countDocuments({ email: "coder@test.local" }), 0);
    const sent = captureMail();
    await m.codes.sendCode("coder@test.local", "Coder", "verify-email"); // no 60 s wait
    await finished("mail", `code-${(await m.EmailCode.findOne({ email: "coder@test.local" }))!._id}`);
    assert.match(sent[0].text, /\b\d{6}\b/);
  });

  test("a notification goes through the push worker; Expo's receipts are scheduled for later", async () => {
    const calls: string[][] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const batch = (JSON.parse(String(init?.body)) as { to: string }[]).map((x) => x.to);
      calls.push(batch);
      return new Response(JSON.stringify({ data: batch.map((to, i) => (i === 0 ? { status: "error", details: { error: "DeviceNotRegistered" } } : { status: "ok", id: `rcpt-${to}` })) }));
    }) as typeof fetch;
    const students = await Promise.all([1, 2, 3].map((i) => newStudent({ pushTokens: [{ token: `ExponentPushToken[p${n}-${i}]` }] })));
    await m.push.pushToUsers(students.map((s) => s._id), { title: "New test", body: "Starts at 10" });
    for (let i = 0; i < 50 && !calls.length; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].length, 3);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const counts = await m.queues.queueCounts();
    assert.ok(((counts.push as Record<string, number>).delayed ?? 0) >= 1, "the receipts job waits 15 minutes");
    const withTokens = await m.User.find({ _id: { $in: students.map((s) => s._id) } }).select("+pushTokens");
    assert.equal(withTokens.filter((u) => u.pushTokens.length === 0).length, 1, "a phone Expo says is gone is forgotten at once");
  });
});
