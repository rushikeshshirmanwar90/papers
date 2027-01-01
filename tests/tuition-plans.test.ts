// Tuition plans (docs/tuition-plans/PLAN.md): the date rules, the states, the
// changes, and who can log in and use the app as a plan runs out. Against a
// throwaway in-memory MongoDB. Run with: npx tsx --test tests/tuition-plans.test.ts
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { NextRequest } from "next/server";
import { addDays, addMonths, dayOf, endDayFor, isDay, planView, startOfDay } from "@/lib/plan-state";

const BASE = "http://localhost:3000";
/** 1 Jan 2027, 10:00 in India. */
const JAN1 = Date.parse("2027-01-01T04:30:00Z");

// lib/plan reaches lib/db, which needs MONGODB_URI when it is imported: the
// in-memory server starts first, then everything that touches the database is loaded.
let mongod: MongoMemoryServer | undefined;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  const [auth, db, plan, planRoute, me, login, sessions, reminders, mailer] = await Promise.all([
    import("@/lib/auth"),
    import("@/lib/db"),
    import("@/lib/plan"),
    import("@/app/api/tuition/plan/route"),
    import("@/app/api/auth/me/route"),
    import("@/app/api/auth/login/route"),
    import("@/lib/session-cache"),
    import("@/lib/plan-reminders"),
    import("@/lib/mailer"),
  ]);
  return {
    auth, db, plan, planRoute, me, login, sessions, reminders, mailer,
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    PlanChange: (await import("@/models/PlanChange")).default,
  };
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "tuition_plans_test";
  process.env.JWT_SECRET = "tuition-plans-jwt-secret-0123456789abcdef";
  process.env.APP_NAME = "Quest";
  process.env.SUPPORT_PHONE = "+91 90000 00000";
  process.env.SUPPORT_WHATSAPP = "+91 90000 00000";
  m = await load();
  await m.db.connectDB();
});

after(async () => {
  await (await import("mongoose")).default.disconnect();
  await mongod?.stop();
});

describe("India days", () => {
  test("a day starts at midnight India time, not UTC", () => {
    assert.equal(dayOf(Date.parse("2027-01-01T18:29:59Z")), "2027-01-01");
    assert.equal(dayOf(Date.parse("2027-01-01T18:30:00Z")), "2027-01-02");
    assert.equal(startOfDay("2027-01-02").toISOString(), "2027-01-01T18:30:00.000Z");
  });

  test("months are calendar months; a missing day becomes the month's last", () => {
    assert.equal(addMonths("2027-01-01", 1), "2027-02-01");
    assert.equal(addMonths("2027-01-31", 1), "2027-02-28");
    assert.equal(addMonths("2028-01-31", 1), "2028-02-29");
    assert.equal(addMonths("2027-11-15", 3), "2028-02-15");
    assert.equal(addMonths("2027-01-01", 12), "2028-01-01");
  });

  test("a plan's end: Monthly from 1 Jan is valid till 31 Jan; 14 days from 1 Jan till 14 Jan", () => {
    assert.equal(addDays(endDayFor("2027-01-01", { months: 1 }), -1), "2027-01-31");
    assert.equal(addDays(endDayFor("2027-01-01", { months: 12 }), -1), "2027-12-31");
    assert.equal(addDays(endDayFor("2027-01-01", { days: 14 }), -1), "2027-01-14");
    assert.equal(endDayFor("2027-01-01", { validTill: "2027-03-31" }), "2027-04-01");
  });

  test("only real days count", () => {
    assert.ok(isDay("2027-02-28"));
    assert.ok(!isDay("2027-02-30"));
    assert.ok(!isDay("2027-2-3"));
    assert.ok(!isDay(20270101));
  });
});

describe("plan states", () => {
  const plan = (validTill: string, graceDays = 3, reminderDays = [7, 1]) => ({
    code: "monthly",
    label: "Monthly",
    startsAt: startOfDay("2027-01-01"),
    endsAt: startOfDay(addDays(validTill, 1)),
    graceDays,
    reminderDays,
    remindersSent: [],
  });
  const at = (day: string, hhmm = "10:00") => Date.parse(`${day}T${hhmm}:00+05:30`);

  test("active, then ends soon, then grace, then expired", () => {
    const t = { active: true, plan: plan("2027-01-31") };
    assert.equal(planView(t, at("2027-01-10")).state, "active");
    assert.equal(planView(t, at("2027-01-10")).daysLeft, 22);
    assert.equal(planView(t, at("2027-01-25")).state, "ending_soon");
    assert.equal(planView(t, at("2027-01-31", "23:59")).state, "ending_soon");
    const grace = planView(t, at("2027-02-01", "00:00"));
    assert.equal(grace.state, "grace");
    assert.equal(grace.daysLeft, 0);
    assert.equal(grace.graceEndsOn, "2027-02-03");
    assert.equal(planView(t, at("2027-02-03", "23:59")).state, "grace");
    assert.equal(planView(t, at("2027-02-04", "00:00")).state, "expired");
  });

  test("no grace days: expired the moment Valid till ends", () => {
    const t = { active: true, plan: plan("2027-01-31", 0) };
    assert.equal(planView(t, at("2027-02-01", "00:00")).state, "expired");
    assert.equal(planView(t, at("2027-02-01")).graceEndsOn, null);
  });

  test("the reminder days decide when it 'ends soon'", () => {
    const t = { active: true, plan: plan("2027-01-31", 3, [15]) };
    assert.equal(planView(t, at("2027-01-17")).state, "ending_soon");
    assert.equal(planView(t, at("2027-01-16")).state, "active");
  });

  test("no plan means no end date; turned off means suspended", () => {
    assert.equal(planView({ active: true }).state, "no_plan");
    assert.equal(planView({ active: false }).state, "suspended");
    assert.equal(planView({ active: false, plan: plan("2027-12-31") }, at("2027-01-10")).state, "suspended");
  });
});

describe("plan changes", () => {
  // Set once the module is loaded (the file's before hook).
  let settings: typeof m.plan.DEFAULT_PLAN_SETTINGS;
  let trial: (typeof settings.presets)[number];
  let monthly: (typeof settings.presets)[number];
  let nextPlan: typeof m.plan.nextPlan;
  let readPlanChange: typeof m.plan.readPlanChange;
  let readPlanSettings: typeof m.plan.readPlanSettings;
  before(() => {
    ({ nextPlan, readPlanChange, readPlanSettings } = m.plan);
    settings = m.plan.DEFAULT_PLAN_SETTINGS;
    trial = settings.presets.find((p) => p.code === "trial")!;
    monthly = settings.presets.find((p) => p.code === "monthly")!;
  });
  const view = (p: ReturnType<typeof m.plan.nextPlan>["plan"], now = JAN1) => planView({ active: true, plan: p }, now);

  test("registering on the free trial: the settings' length, grace and reminders", () => {
    const { plan, kind } = nextPlan(null, { action: "start", preset: trial, length: { days: 14 } }, settings, JAN1);
    assert.equal(kind, "started");
    assert.equal(view(plan).validFrom, "2027-01-01");
    assert.equal(view(plan).validTill, "2027-01-14");
    assert.equal(plan.label, "Free trial");
    assert.equal(plan.graceDays, 3);
    assert.deepEqual(plan.reminderDays, [7, 1]);
  });

  test("a preset's length and the defaults can be changed for one tuition", () => {
    const { change } = readPlanChange({ action: "start", preset: "trial", days: 20, graceDays: 5, reminderDays: [3, 10, 3] }, settings, ["start"]);
    const { plan } = nextPlan(null, change, settings, JAN1);
    assert.equal(view(plan).validTill, "2027-01-20");
    assert.equal(plan.label, "Free trial");
    assert.equal(plan.graceDays, 5);
    assert.deepEqual(plan.reminderDays, [10, 3]);
  });

  test("extending early adds to what's left; extending after it ran out starts today", () => {
    const start = nextPlan(null, { action: "start", preset: monthly, length: { months: 1 } }, settings, JAN1).plan;
    const early = nextPlan(start, { action: "extend", preset: monthly, length: { months: 1 } }, settings, Date.parse("2027-01-25T10:00:00+05:30"));
    assert.equal(early.kind, "extended");
    assert.equal(view(early.plan).validFrom, "2027-01-01");
    assert.equal(view(early.plan).validTill, "2027-02-28");

    const late = nextPlan(start, { action: "extend", preset: monthly, length: { months: 1 } }, settings, Date.parse("2027-02-10T10:00:00+05:30"));
    assert.equal(view(late.plan).validFrom, "2027-02-10");
    assert.equal(view(late.plan).validTill, "2027-03-09");
  });

  test("extending keeps the tuition's own grace and reminders", () => {
    const start = nextPlan(null, { action: "start", preset: monthly, length: { months: 1 }, graceDays: 0, reminderDays: [2] }, settings, JAN1).plan;
    const { plan } = nextPlan(start, { action: "extend", preset: monthly, length: { months: 1 } }, settings, JAN1);
    assert.equal(plan.graceDays, 0);
    assert.deepEqual(plan.reminderDays, [2]);
  });

  test("set_end moves Valid till; end_now ends it today with no grace", () => {
    const start = nextPlan(null, { action: "start", preset: monthly, length: { months: 1 } }, settings, JAN1).plan;
    const moved = nextPlan(start, { action: "set_end", validTill: "2027-03-15" }, settings, JAN1);
    assert.equal(moved.kind, "changed");
    assert.equal(view(moved.plan).validTill, "2027-03-15");
    assert.equal(moved.plan.label, "Monthly");

    const ended = nextPlan(start, { action: "end_now" }, settings, JAN1);
    assert.equal(ended.kind, "ended_early");
    assert.equal(planView({ active: true, plan: ended.plan }, JAN1).state, "expired");
  });

  test("a plan that would already be over is refused", () => {
    assert.throws(() => nextPlan(null, { action: "start", preset: null, startDay: "2026-12-01", length: { validTill: "2026-12-31" } }, settings, JAN1), /already be over/);
    assert.throws(() => nextPlan(null, { action: "start", preset: null, length: { validTill: "2026-12-31" } }, settings, JAN1), /before Valid from/);
  });

  test("set_end and end_now need a note; an unknown preset is refused", () => {
    assert.throws(() => readPlanChange({ action: "end_now" }, settings, ["end_now"]), /why/);
    assert.throws(() => readPlanChange({ action: "set_end", validTill: "2027-02-01" }, settings, ["set_end"]), /why/);
    assert.throws(() => readPlanChange({ action: "extend", preset: "lifetime" }, settings, ["extend"]), /isn't offered/);
    assert.throws(() => readPlanChange({ action: "extend", preset: "monthly" }, settings, ["start"]), /Choose what/);
  });

  test("a payment is recorded when an amount is given", () => {
    const { payment } = readPlanChange({ action: "extend", preset: "yearly", payment: { amount: "11999", method: "upi", reference: "UTR123" } }, settings, ["extend"]);
    assert.deepEqual(payment, { amount: 11999, currency: "INR", method: "upi", reference: "UTR123" });
    assert.equal(readPlanChange({ action: "extend", preset: "yearly", payment: { amount: "" } }, settings, ["extend"]).payment, null);
  });

  test("plan settings: presets checked, codes made from names, reminders sorted", () => {
    const saved = readPlanSettings({
      graceDays: 5,
      reminderDays: [1, 14, 7],
      presets: [{ label: "Free trial", days: 21 }, { label: "Two months", months: 2 }],
      defaultPreset: "free_trial",
    });
    assert.deepEqual(saved.presets, [{ code: "free_trial", label: "Free trial", days: 21 }, { code: "two_months", label: "Two months", months: 2 }]);
    assert.deepEqual(saved.reminderDays, [14, 7, 1]);
    assert.throws(() => readPlanSettings({ graceDays: 3, presets: [{ label: "X", days: 3, months: 1 }], defaultPreset: "x" }), /not both/);
    assert.throws(() => readPlanSettings({ graceDays: 3, presets: [{ label: "Custom", days: 3 }], defaultPreset: "custom" }), /different code/);
    assert.throws(() => readPlanSettings({ graceDays: 3, presets: [{ label: "A", days: 3 }], defaultPreset: "b" }), /start on/);
    assert.throws(() => readPlanSettings({ graceDays: -1, presets: [{ label: "A", days: 3 }], defaultPreset: "a" }), /Grace days/);
  });
});

describe("who can use the app as the plan runs out", () => {
  const ids: Record<string, string> = {};
  const tokens: Record<string, string> = {};

  const req = (method: string, path: string, token?: string, body?: unknown) =>
    new NextRequest(`${BASE}${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

  async function json(res: Response, status: number) {
    const body = await res.json();
    assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(body)}`);
    return body;
  }

  /** Moves the plan's Valid till straight in the database (changePlan refuses past dates), then forgets the cached access. */
  async function setEnd(validTill: string, graceDays = 3) {
    await m.Tuition.updateOne({ _id: ids.tuition }, { $set: { "plan.endsAt": startOfDay(addDays(validTill, 1)), "plan.graceDays": graceDays } });
    await m.sessions.forgetTuition(ids.tuition);
  }

  before(async () => {
    const tuition = await m.Tuition.create({ name: "Latur Classes" });
    ids.tuition = String(tuition._id);
    const hash = await m.auth.hashPassword("password123");
    const user = (email: string, role: string, extra: Record<string, unknown> = {}) =>
      m.User.create({ email, name: email.split("@")[0], passwordHash: hash, role, tuitionId: tuition._id, emailVerified: true, ...extra });
    const owner = await user("owner@test.local", "tuition");
    const kid = await user("kid@test.local", "student", { program: "JEE", standard: "11th" });
    const teacher = await user("sir@test.local", "teacher", { subjects: ["Physics"] });
    tokens.owner = await m.auth.signToken(owner);
    tokens.kid = await m.auth.signToken(kid);
    tokens.teacher = await m.auth.signToken(teacher);
  });

  const loginAs = (email: string) => m.login.POST(req("POST", "/api/auth/login", undefined, { email, password: "password123" }), {});

  test("a tuition without a plan works as before", async () => {
    await json(await loginAs("kid@test.local"), 200);
    const { user } = await json(await m.me.GET(req("GET", "/api/auth/me", tokens.owner), {}), 200);
    assert.equal(user.plan.state, "no_plan");
    await m.auth.requireMember(req("GET", "/x", tokens.kid));
  });

  test("starting a plan records it, and the owner sees it", async () => {
    const view = await m.plan.changePlan(ids.tuition, { change: { action: "start", preset: null, length: { days: 30 } }, note: "registered", by: { type: "admin", label: "test" } });
    assert.equal(view.state, "active");
    const rows = await m.PlanChange.find({ tuitionId: ids.tuition }).lean();
    assert.equal(rows.length, 1);
    assert.equal((rows[0] as { kind: string }).kind, "started");

    const body = await json(await m.planRoute.GET(req("GET", "/api/tuition/plan", tokens.owner), {}), 200);
    assert.equal(body.plan.state, "active");
    assert.equal(body.plan.daysLeft, 30);
    assert.equal(body.app.name, "Quest");
    assert.equal(body.app.support.whatsappUrl, "https://wa.me/919000000000");

    // Teachers and students don't see plans.
    await json(await m.planRoute.GET(req("GET", "/api/tuition/plan", tokens.teacher), {}), 403);
    const { user } = await json(await m.me.GET(req("GET", "/api/auth/me", tokens.kid), {}), 200);
    assert.deepEqual(user.plan, { state: "ok" });
  });

  test("in the grace period everyone still works", async () => {
    await setEnd(addDays(dayOf(Date.now()), -1));
    await json(await loginAs("kid@test.local"), 200);
    await m.auth.requireMember(req("GET", "/x", tokens.kid));
    await m.auth.requireUser(req("GET", "/x", tokens.owner), "tuition");
    const { user } = await json(await m.me.GET(req("GET", "/api/auth/me", tokens.owner), {}), 200);
    assert.equal(user.plan.state, "grace");
  });

  test("expired: teachers and students are stopped at login and on every request", async () => {
    await setEnd(addDays(dayOf(Date.now()), -10));
    const body = await json(await loginAs("kid@test.local"), 403);
    assert.equal(body.code, "plan_expired");
    assert.match(body.error ?? body.message, /Latur Classes's plan has expired/);
    await json(await loginAs("sir@test.local"), 403);
    await assert.rejects(m.auth.requireMember(req("GET", "/x", tokens.kid)), (e: { code?: string }) => e.code === "plan_expired");
    await assert.rejects(m.auth.requireUser(req("GET", "/x", tokens.teacher)), (e: { code?: string }) => e.code === "plan_expired");
    await json(await m.me.GET(req("GET", "/api/auth/me", tokens.kid), {}), 403);
  });

  test("expired: the owner still logs in and sees the plan, but can't use the rest", async () => {
    const { user } = await json(await loginAs("owner@test.local"), 200);
    assert.equal(user.plan.state, "expired");
    await json(await m.me.GET(req("GET", "/api/auth/me", tokens.owner), {}), 200);
    const body = await json(await m.planRoute.GET(req("GET", "/api/tuition/plan", tokens.owner), {}), 200);
    assert.equal(body.plan.state, "expired");
    await assert.rejects(m.auth.requireUser(req("GET", "/x", tokens.owner), "tuition"), (e: { code?: string }) => e.code === "plan_expired");
    await assert.rejects(m.auth.requireMember(req("GET", "/x", tokens.owner)), (e: { code?: string }) => e.code === "plan_expired");
  });

  test("renewing lets everyone back in at once", async () => {
    await m.plan.changePlan(ids.tuition, { change: { action: "extend", preset: null, length: { months: 1 } }, by: { type: "admin", label: "test" } });
    await json(await loginAs("kid@test.local"), 200);
    await m.auth.requireMember(req("GET", "/x", tokens.kid));
    const { user } = await json(await m.me.GET(req("GET", "/api/auth/me", tokens.owner), {}), 200);
    assert.equal(user.plan.state, "active");
    assert.equal(user.plan.validFrom, dayOf(Date.now()));
  });

  test("a suspended tuition stops everyone, plan or not", async () => {
    await m.Tuition.updateOne({ _id: ids.tuition }, { active: false });
    await json(await loginAs("owner@test.local"), 403);
    await assert.rejects(m.auth.requireAccount(req("GET", "/x", tokens.owner)), (e: { status?: number }) => e.status === 401);
    await m.Tuition.updateOne({ _id: ids.tuition }, { active: true });
  });

  test("an owner the admin registered can't log in with a password before setting up", async () => {
    await m.User.create({ email: "new-owner@test.local", name: "New", passwordHash: await m.auth.hashPassword("password123"), role: "tuition", tuitionId: ids.tuition, accountStatus: "invited" });
    const body = await json(await loginAs("new-owner@test.local"), 403);
    assert.equal(body.code, "setup_required");
  });
});

describe("plan reminders", () => {
  const at = (day: string) => Date.parse(`${day}T09:00:00+05:30`);
  const plan = (reminderDays = [7, 1], remindersSent: string[] = [], graceDays = 3) => ({
    code: "monthly",
    label: "Monthly",
    startsAt: startOfDay("2027-01-01"),
    endsAt: startOfDay("2027-02-01"),
    graceDays,
    reminderDays,
    remindersSent,
  });
  const due = (p: ReturnType<typeof plan>, day: string) => m.reminders.dueReminder(p, planView({ active: true, plan: p }, at(day)));

  test("on the reminder days before Valid till, once each", () => {
    assert.equal(due(plan(), "2027-01-23"), null, "8 days before: nothing yet");
    assert.deepEqual(due(plan(), "2027-01-24"), { kind: "ends_soon", daysBefore: 7, keys: ["7d:2027-01-31"] });
    assert.equal(due(plan([7, 1], ["7d:2027-01-31"]), "2027-01-27"), null, "already sent");
    assert.deepEqual(due(plan([7, 1], ["7d:2027-01-31"]), "2027-01-30"), { kind: "ends_soon", daysBefore: 1, keys: ["1d:2027-01-31"] });
  });

  test("a missed day is caught up with one message, not two", () => {
    assert.deepEqual(due(plan(), "2027-01-31"), { kind: "ends_soon", daysBefore: 0, keys: ["7d:2027-01-31", "1d:2027-01-31"] });
  });

  test("the day it expires, then when access pauses; a new end date starts them over", () => {
    assert.equal(due(plan(), "2027-02-01")!.kind, "expired");
    assert.equal(due(plan([7, 1], ["expired:2027-01-31"]), "2027-02-03"), null, "still in grace");
    assert.equal(due(plan([7, 1], ["expired:2027-01-31"]), "2027-02-04")!.kind, "paused");
    assert.equal(due(plan([7, 1], [], 0), "2027-02-01")!.kind, "paused", "no grace: straight to paused");
    assert.deepEqual(due(plan([7, 1], ["7d:2026-12-31", "1d:2026-12-31"]), "2027-01-24")!.keys, ["7d:2027-01-31"]);
  });

  test("the daily run emails the owner once, and says when", async () => {
    const sent: { to: string; subject: string; text: string }[] = [];
    m.mailer.setMailTransport({ sendMail: async (mail: { to: string; subject: string; text: string }) => void sent.push(mail) } as never);
    try {
      const t = await m.Tuition.create({ name: "Reminder Classes" });
      await m.User.create({ email: "remind@test.local", name: "Rina", passwordHash: "x", role: "tuition", tuitionId: t._id });
      await m.plan.changePlan(t._id, { change: { action: "start", preset: null, length: { months: 1 }, startDay: "2027-01-01" }, by: { type: "admin", label: "test" } }, at("2027-01-01"));

      await m.reminders.sendPlanReminders(at("2027-01-24"));
      await m.reminders.sendPlanReminders(at("2027-01-24"));
      const mine = () => sent.filter((s) => s.to === "remind@test.local");
      assert.equal(mine().length, 1, "once, even run twice");
      assert.equal(mine()[0].subject, "Your Quest plan ends in 7 days");
      assert.match(mine()[0].text, /valid till 31 Jan 2027/);

      await m.reminders.sendPlanReminders(at("2027-02-01"));
      assert.equal(mine().at(-1)!.subject, "Your Quest plan has expired");
      assert.match(mine().at(-1)!.text, /keeps working until 3 Feb 2027/);
    } finally {
      m.mailer.setMailTransport(null);
    }
  });

  test("a failed email is tried again the next run", async () => {
    let fail = true;
    const sent: string[] = [];
    m.mailer.setMailTransport({ sendMail: async (mail: { to: string }) => { if (fail) throw Object.assign(new Error("down"), { responseCode: 421 }); sent.push(mail.to); } } as never);
    try {
      const t = await m.Tuition.create({ name: "Flaky Classes" });
      await m.User.create({ email: "flaky@test.local", name: "F", passwordHash: "x", role: "tuition", tuitionId: t._id });
      await m.plan.changePlan(t._id, { change: { action: "start", preset: null, length: { months: 1 }, startDay: "2027-01-01" }, by: { type: "admin", label: "test" } }, at("2027-01-01"));
      await m.reminders.sendPlanReminders(at("2027-01-30"));
      assert.deepEqual(sent, []);
      fail = false;
      await m.reminders.sendPlanReminders(at("2027-01-30"));
      assert.deepEqual(sent.filter((s) => s === "flaky@test.local"), ["flaky@test.local"]);
    } finally {
      m.mailer.setMailTransport(null);
    }
  });
});
