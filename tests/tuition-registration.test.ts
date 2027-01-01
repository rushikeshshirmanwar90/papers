// Registering a tuition from the admin console, the welcome email, the owner's
// first login with an emailed code, and the admin's plan routes
// (docs/tuition-plans/PLAN.md). Against a throwaway in-memory MongoDB, with
// email captured instead of sent. Run with: npx tsx --test tests/tuition-registration.test.ts
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import nodemailer from "nodemailer";
import { NextRequest } from "next/server";
import { addDays, dayOf } from "@/lib/plan-state";

const BASE = "http://localhost:3000";
const HOST = "localhost:3000";

let mongod: MongoMemoryServer | undefined;
let m: Awaited<ReturnType<typeof load>>;
const sent: { to: string; subject: string; text: string; html: string }[] = [];

async function load() {
  const [adminTuitions, adminTuition, adminPlan, adminWelcome, planSettings, setupSend, setup, login, forgot, reset, adminSession, mailer, db] = await Promise.all([
    import("@/app/api/admin/tuitions/route"),
    import("@/app/api/admin/tuitions/[id]/route"),
    import("@/app/api/admin/tuitions/[id]/plan/route"),
    import("@/app/api/admin/tuitions/[id]/welcome/route"),
    import("@/app/api/admin/plan-settings/route"),
    import("@/app/api/auth/setup/send/route"),
    import("@/app/api/auth/setup/route"),
    import("@/app/api/auth/login/route"),
    import("@/app/api/auth/forgot-password/route"),
    import("@/app/api/auth/reset-password/route"),
    import("@/lib/admin-session"),
    import("@/lib/mailer"),
    import("@/lib/db"),
  ]);
  return {
    adminTuitions, adminTuition, adminPlan, adminWelcome, planSettings, setupSend, setup, login, forgot, reset, adminSession, mailer, db,
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    PlanChange: (await import("@/models/PlanChange")).default,
  };
}

async function adminHeaders() {
  return { cookie: `${m.adminSession.ADMIN_COOKIE}=${await m.adminSession.signAdminSession()}`, origin: BASE, host: HOST };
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

const ctx = (id: string) => ({ params: { id } });
const codeIn = (text: string) => text.match(/\b(\d{6})\b/)?.[1] ?? "";
const lastMailTo = (to: string) => sent.filter((s) => s.to === to).at(-1);

before(async () => {
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "tuition_registration_test";
  process.env.JWT_SECRET = "tuition-registration-jwt-secret-0123456789";
  process.env.ADMIN_API_KEY = "tuition-registration-admin-key-0123456789";
  for (const n of Object.keys(process.env)) if (n.startsWith("REDIS_")) delete process.env[n];
  for (const n of ["APP_NAME", "PLAY_STORE_URL", "APP_STORE_URL", "SUPPORT_EMAIL", "SUPPORT_PHONE", "SUPPORT_WHATSAPP", "MAIL_FROM_NAME", "SMTP_USER"]) delete process.env[n];
  m = await load();
  await m.db.connectDB();
  const jsonTransport = nodemailer.createTransport({ jsonTransport: true });
  m.mailer.setMailTransport({
    sendMail: async (mail: { to: string; subject: string; text: string; html: string }) => {
      sent.push({ to: mail.to, subject: mail.subject, text: mail.text, html: mail.html });
      return jsonTransport.sendMail(mail);
    },
  } as unknown as ReturnType<typeof nodemailer.createTransport>);
});

after(async () => {
  m.mailer.setMailTransport(null);
  await (await import("mongoose")).default.disconnect();
  await mongod?.stop();
});

const registration = (extra: Record<string, unknown> = {}) => ({
  name: "Sharma Classes",
  phone: "9800000000",
  address: "12 Station Road",
  city: "Latur",
  state: "Maharashtra",
  pincode: "413512",
  gstin: "27abcde1234f1z5",
  programs: ["JEE", "NEET"],
  expectedStudents: "51-200",
  source: "referral",
  notes: "Met at the Latur expo",
  adminName: "Ravi Sharma",
  loginEmail: "ravi@sharma.test",
  ownerPhone: "9811111111",
  plan: { preset: "trial" },
  ...extra,
});

describe("registering a tuition", () => {
  const ids: Record<string, string> = {};

  test("creates the tuition, an owner who must set up, the plan, and sends the welcome email", async () => {
    const body = await json(await m.adminTuitions.POST(req("POST", "/api/admin/tuitions", await adminHeaders(), registration()), {}), 200);
    ids.tuition = body.tuition.id;
    assert.equal(body.login.setUp, false);
    assert.equal(body.plan.label, "Free trial");
    assert.equal(body.plan.validTill, addDays(dayOf(Date.now()), 13));
    assert.equal(body.welcome.emailStatus, "sent");

    const tuition = await m.Tuition.findById(ids.tuition).lean<Record<string, unknown>>();
    assert.equal(tuition!.city, "Latur");
    assert.equal(tuition!.gstin, "27ABCDE1234F1Z5");
    assert.equal(tuition!.email, "ravi@sharma.test", "the login email is the contact email when none is given");
    const owner = await m.User.findOne({ email: "ravi@sharma.test" }).lean<Record<string, unknown>>();
    assert.equal(owner!.accountStatus, "invited");
    assert.equal(owner!.emailVerified, false);
    assert.equal(owner!.phone, "9811111111");
    assert.equal(owner!.invitationStatus, "sent");
    assert.equal(await m.PlanChange.countDocuments({ tuitionId: ids.tuition, kind: "started" }), 1);

    const mail = lastMailTo("ravi@sharma.test")!;
    assert.equal(mail.subject, "Sharma Classes is now registered on Quest");
    assert.match(mail.text, /Free trial, valid till/);
    assert.match(mail.text, /First time\? Set up your account/);
    assert.match(mail.text, /Download the Quest app from the Google Play Store \(Android\) or the Apple App Store \(iPhone\)/, "without store links, plain words");
    assert.doesNotMatch(mail.text, /Need help/, "no support contact is set");
    assert.doesNotMatch(mail.text, /\b\d{6}\b/, "no code in the welcome email");
  });

  test("store links and support contact from the environment appear once set", async () => {
    process.env.PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.codewithrushi.quest";
    process.env.SUPPORT_EMAIL = "help@quest.test";
    process.env.SUPPORT_WHATSAPP = "+91 98000 00000";
    process.env.APP_STORE_URL = "not a link";
    try {
      await json(await m.adminWelcome.POST(req("POST", `/api/admin/tuitions/${ids.tuition}/welcome`, await adminHeaders()), ctx(ids.tuition)), 200);
      const mail = lastMailTo("ravi@sharma.test")!;
      assert.match(mail.html, /href="https:\/\/play\.google\.com[^"]*"[^>]*>Google Play</);
      assert.doesNotMatch(mail.html, />App Store</, "a malformed link is left out");
      assert.match(mail.text, /It's also on the Apple App Store/);
      assert.match(mail.text, /Need help\? email help@quest\.test · WhatsApp \+91 98000 00000/);
      assert.match(mail.html, /https:\/\/wa\.me\/919800000000/);
    } finally {
      for (const n of ["PLAY_STORE_URL", "SUPPORT_EMAIL", "SUPPORT_WHATSAPP", "APP_STORE_URL"]) delete process.env[n];
    }
  });

  test("a taken login email is refused and leaves nothing behind", async () => {
    const before = await m.Tuition.countDocuments();
    const body = await json(await m.adminTuitions.POST(req("POST", "/api/admin/tuitions", await adminHeaders(), registration({ name: "Copy Classes" })), {}), 400);
    assert.match(body.error, /already exists/);
    assert.equal(await m.Tuition.countDocuments(), before);
  });

  test("bad details are refused before anything is written", async () => {
    const before = await m.Tuition.countDocuments();
    for (const [extra, message] of [
      [{ pincode: "12345" }, /6 digits/],
      [{ gstin: "XX" }, /GSTIN/],
      [{ plan: { preset: "lifetime" } }, /isn't offered/],
      [{ plan: { preset: "trial", validTill: "2020-01-01" } }, /before Valid from|already be over/],
      [{ expectedStudents: "lots" }, /number of students/],
    ] as const) {
      const body = await json(await m.adminTuitions.POST(req("POST", "/api/admin/tuitions", await adminHeaders(), registration({ loginEmail: "new@x.test", ...extra })), {}), 400);
      assert.match(body.error, message);
    }
    assert.equal(await m.Tuition.countDocuments(), before);
  });

  test("the old script body with a password still makes a ready login, with no email", async () => {
    const count = sent.length;
    const body = await json(await m.adminTuitions.POST(req("POST", "/api/admin/tuitions", { "x-admin-key": process.env.ADMIN_API_KEY! }, { name: "Script Classes", loginEmail: "script@x.test", password: "password123" }), {}), 200);
    assert.equal(body.login.setUp, true);
    assert.equal(body.plan.state, "no_plan");
    assert.equal(sent.length, count);
    await json(await m.login.POST(req("POST", "/api/auth/login", {}, { email: "script@x.test", password: "password123" }), {}), 200);
  });

  test("the list shows plans and who hasn't set up, and filters by them", async () => {
    const headers = await adminHeaders();
    const all = await json(await m.adminTuitions.GET(req("GET", "/api/admin/tuitions", headers), {}), 200);
    const sharma = all.tuitions.find((t: { id: string }) => t.id === ids.tuition);
    assert.equal(sharma.setUp, false);
    assert.equal(sharma.plan.state, "active");
    assert.equal(all.counts.not_set_up, 1);
    assert.equal(all.counts.no_plan, 1);
    const notSetUp = await json(await m.adminTuitions.GET(req("GET", "/api/admin/tuitions?filter=not_set_up", headers), {}), 200);
    assert.deepEqual(notSetUp.tuitions.map((t: { name: string }) => t.name), ["Sharma Classes"]);
  });

  test("the tuition page shows its details, plan and owner status; edits keep the plan", async () => {
    const headers = await adminHeaders();
    const page = await json(await m.adminTuition.GET(req("GET", `/api/admin/tuitions/${ids.tuition}`, headers), ctx(ids.tuition)), 200);
    assert.deepEqual(page.tuition.programs, ["JEE", "NEET"]);
    assert.equal(page.login.setUp, false);
    assert.equal(page.login.welcomeEmail.status, "sent");
    const edited = await json(await m.adminTuition.PATCH(req("PATCH", `/api/admin/tuitions/${ids.tuition}`, headers, { city: "Pune", ownerPhone: "9822222222" }), ctx(ids.tuition)), 200);
    assert.equal(edited.tuition.city, "Pune");
    assert.equal(edited.plan.label, "Free trial");
    assert.equal((await m.User.findOne({ email: "ravi@sharma.test" }).lean<{ phone: string }>())!.phone, "9822222222");
  });

  describe("the owner's first login", () => {
    test("a password login is refused with setup_required", async () => {
      const body = await json(await m.login.POST(req("POST", "/api/auth/login", {}, { email: "ravi@sharma.test", password: "anything123" }), {}), 403);
      assert.equal(body.code, "setup_required");
    });

    test("asking for a code answers the same for unknown and set-up accounts, and emails only the invited owner", async () => {
      const count = sent.length;
      for (const address of ["nobody@x.test", "script@x.test"]) {
        const body = await json(await m.setupSend.POST(req("POST", "/api/auth/setup/send", {}, { email: address }), {}), 200);
        assert.match(body.message, /If this email was registered/);
      }
      assert.equal(sent.length, count);
      await json(await m.setupSend.POST(req("POST", "/api/auth/setup/send", {}, { email: "Ravi@Sharma.test" }), {}), 200);
      const mail = lastMailTo("ravi@sharma.test")!;
      assert.equal(mail.subject, "Your code to set up your account");
      assert.equal(sent.length, count + 1);
    });

    test("a wrong code is refused; the right one sets the password and logs in", async () => {
      const code = codeIn(lastMailTo("ravi@sharma.test")!.text);
      assert.equal(code.length, 6);
      const wrong = code === "000000" ? "111111" : "000000";
      await json(await m.setup.POST(req("POST", "/api/auth/setup", {}, { email: "ravi@sharma.test", code: wrong, newPassword: "my-new-pass" }), {}), 400);
      await json(await m.setup.POST(req("POST", "/api/auth/setup", {}, { email: "ravi@sharma.test", code, newPassword: "short" }), {}), 400);
      const body = await json(await m.setup.POST(req("POST", "/api/auth/setup", {}, { email: "ravi@sharma.test", code, newPassword: "my-new-pass" }), {}), 200);
      assert.ok(body.token);
      assert.equal(body.user.role, "tuition");
      assert.equal(body.user.emailVerified, true);
      assert.equal(body.user.plan.label, "Free trial");

      // The code is used up, and from now on it's email and password.
      await json(await m.setup.POST(req("POST", "/api/auth/setup", {}, { email: "ravi@sharma.test", code, newPassword: "another-pass" }), {}), 400);
      await json(await m.login.POST(req("POST", "/api/auth/login", {}, { email: "ravi@sharma.test", password: "my-new-pass" }), {}), 200);
      const owner = await m.User.findOne({ email: "ravi@sharma.test" }).lean<{ accountStatus: string }>();
      assert.equal(owner!.accountStatus, "active");
    });

    test("once set up, the welcome email can't be resent", async () => {
      const body = await json(await m.adminWelcome.POST(req("POST", `/api/admin/tuitions/${ids.tuition}/welcome`, await adminHeaders()), ctx(ids.tuition)), 400);
      assert.match(body.error, /Forgot password/);
    });

    test("Forgot password also sets up an invited owner", async () => {
      await json(await m.adminTuitions.POST(req("POST", "/api/admin/tuitions", await adminHeaders(), registration({ name: "Forgetful Classes", loginEmail: "forget@x.test" })), {}), 200);
      await json(await m.forgot.POST(req("POST", "/api/auth/forgot-password", {}, { email: "forget@x.test" }), {}), 200);
      const code = codeIn(lastMailTo("forget@x.test")!.text);
      await json(await m.reset.POST(req("POST", "/api/auth/reset-password", {}, { email: "forget@x.test", code, newPassword: "forgot-pass-1" }), {}), 200);
      await json(await m.login.POST(req("POST", "/api/auth/login", {}, { email: "forget@x.test", password: "forgot-pass-1" }), {}), 200);
    });
  });

  describe("the admin's plan routes", () => {
    test("extend, with a payment, then correct the end date and end it; every change is in the history", async () => {
      const headers = await adminHeaders();
      const path = `/api/admin/tuitions/${ids.tuition}/plan`;
      const start = await json(await m.adminPlan.GET(req("GET", path, headers), ctx(ids.tuition)), 200);
      const trialEnd = start.plan.validTill;

      const extended = await json(await m.adminPlan.POST(req("POST", path, headers, { action: "extend", preset: "yearly", payment: { amount: 11999, method: "upi", reference: "UTR1" } }), ctx(ids.tuition)), 200);
      assert.equal(extended.plan.label, "Yearly");
      assert.equal(extended.plan.validFrom, start.plan.validFrom, "renewed before the end: the same plan runs on");
      assert.ok(extended.plan.validTill > trialEnd);
      assert.equal(extended.history[0].payment.amount, 11999);
      assert.equal(extended.history[0].by, "Admin console");

      await json(await m.adminPlan.POST(req("POST", path, headers, { action: "set_end", validTill: "2030-01-01" }), ctx(ids.tuition)), 400);
      const moved = await json(await m.adminPlan.POST(req("POST", path, headers, { action: "set_end", validTill: "2030-01-01", note: "Goodwill" }), ctx(ids.tuition)), 200);
      assert.equal(moved.plan.validTill, "2030-01-01");

      const ended = await json(await m.adminPlan.POST(req("POST", path, headers, { action: "end_now", note: "Stopped paying" }), ctx(ids.tuition)), 200);
      assert.equal(ended.plan.state, "expired");
      assert.deepEqual(ended.history.map((h: { kind: string }) => h.kind), ["ended_early", "changed", "extended", "started"]);

      // Expired: the owner still logs in (to see the plan).
      const login = await json(await m.login.POST(req("POST", "/api/auth/login", {}, { email: "ravi@sharma.test", password: "my-new-pass" }), {}), 200);
      assert.equal(login.user.plan.state, "expired");
    });

    test("plan settings: saved defaults are what the next registration uses", async () => {
      const headers = await adminHeaders();
      const current = await json(await m.planSettings.GET(req("GET", "/api/admin/plan-settings", headers), {}), 200);
      assert.equal(current.settings.presets[0].days, 14);
      await json(await m.planSettings.PUT(req("PUT", "/api/admin/plan-settings", headers, { graceDays: 5, reminderDays: [10, 2], presets: [{ label: "Free trial", code: "trial", days: 20 }, { label: "Yearly", months: 12 }], defaultPreset: "trial" }), {}), 200);
      const body = await json(await m.adminTuitions.POST(req("POST", "/api/admin/tuitions", headers, registration({ name: "Later Classes", loginEmail: "later@x.test" })), {}), 200);
      assert.equal(body.plan.validTill, addDays(dayOf(Date.now()), 19));
      assert.equal(body.plan.graceDays, 5);
      assert.deepEqual(body.plan.reminderDays, [10, 2]);
      // The Sharma tuition's dates didn't move.
      const sharma = await json(await m.adminPlan.GET(req("GET", `/api/admin/tuitions/${ids.tuition}/plan`, headers), ctx(ids.tuition)), 200);
      assert.equal(sharma.plan.graceDays, 0);
    });

    test("the plan routes are for the admin only", async () => {
      await json(await m.adminPlan.GET(req("GET", `/api/admin/tuitions/${ids.tuition}/plan`, {}), ctx(ids.tuition)), 401);
      await json(await m.planSettings.PUT(req("PUT", "/api/admin/plan-settings", { cookie: (await adminHeaders()).cookie, host: HOST, origin: "https://evil.test" }, {}), {}), 403);
    });
  });
});
