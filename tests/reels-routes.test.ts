// Question Reels: the real route handlers against a throwaway in-memory MongoDB. Students only;
// cards never carry an answer; the server's 60-second clock (right, wrong, timed out, the 5 s
// grace, skipped, set aside and resumed, lost); XP up and down (never below 0, levels that drop,
// the league, a goal already met, the day's practice cap); the mix (taught in class, weak topics,
// mistakes due again) and easier questions after 3 misses in a row; XP switched off; who may call
// each route (every kind of caller), input of the wrong kind, and one reel answered five times at once.
// Run with: npm test
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";

const BASE = "http://localhost:3000";
const DAY = 86_400_000;

let mongod: MongoMemoryReplSet;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    next: await import("@/app/api/reels/next/route"),
    start: await import("@/app/api/reels/start/route"),
    leave: await import("@/app/api/reels/leave/route"),
    answer: await import("@/app/api/reels/answer/route"),
    serve: await import("@/lib/reels/serve"),
    rules: await import("@/lib/reels/rules"),
    award: await import("@/lib/engagement/award"),
    auth: await import("@/lib/auth"),
    db: await import("@/lib/db"),
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    Batch: (await import("@/models/Batch")).default,
    Question: (await import("@/models/Question")).default,
    PracticeAnswer: (await import("@/models/PracticeAnswer")).default,
    SyllabusProgress: (await import("@/models/SyllabusProgress")).default,
    ReelProfile: (await import("@/models/ReelProfile")).default,
    ReelServe: (await import("@/models/ReelServe")).default,
    XpEvent: (await import("@/models/XpEvent")).default,
    DailyActivity: (await import("@/models/DailyActivity")).default,
    StudentEngagement: (await import("@/models/StudentEngagement")).default,
    LeagueScore: (await import("@/models/LeagueScore")).default,
  };
}

// The server's clock: noon IST on a Monday, moved by tick().
let clock = Date.UTC(2026, 11, 21, 6, 30);
const tick = (ms: number) => {
  clock += ms;
};

const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};

type Card = {
  id: string;
  kind: string;
  why: string;
  status: string;
  msLeft: number;
  subject: string;
  chapter: string;
  topic: string;
  difficulty: "Easy" | "Medium" | "Hard";
  xp: { right: number; fast: number; wrong: number; skip: number };
  question: { questionText: string; optionD: string; answerType: string };
};

async function seed() {
  const { Tuition, User, Batch, Question, auth } = m;
  const tuition = await Tuition.create({ name: "Tuition A" });
  const off = await Tuition.create({ name: "Tuition Off", engagement: { enabled: false } });
  const user = (email: string, role: string, t = tuition, extra: Record<string, unknown> = {}) =>
    User.create({ email, name: email, passwordHash: "x", role, tuitionId: t._id, emailVerified: true, ...extra });
  const teacher = await user("teacher@test.local", "teacher");
  const batch = await Batch.create({ tuitionId: tuition._id, name: "11 JEE", track: "JEE", standard: "11th", subjects: ["Physics", "Chemistry", "Mathematics"], teachers: [{ teacherId: teacher._id, subject: "Physics" }] });
  for (const key of ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "s10"]) {
    const u = await user(`${key}@test.local`, "student", tuition, { track: "JEE", standard: "11th", batchId: batch._id });
    tokens[key] = await auth.signToken(u);
    ids[key] = String(u._id);
  }
  const offBatch = await Batch.create({ tuitionId: off._id, name: "11 JEE", track: "JEE", standard: "11th", subjects: ["Physics"], teachers: [] });
  const offStudent = await user("off@test.local", "student", off, { track: "JEE", standard: "11th", batchId: offBatch._id });
  tokens.off = await auth.signToken(offStudent);
  // General Tuition has no question bank.
  tokens.general = await auth.signToken(await user("general@test.local", "student", tuition, { track: "General", standard: "11th" }));
  tokens.teacher = await auth.signToken(teacher);
  ids.tuition = String(tuition._id);
  ids.batch = String(batch._id);
  ids.teacher = String(teacher._id);

  const paperId = new (await import("mongoose")).Types.ObjectId();
  let n = 0;
  const make = (subject: string, chapter: string, topic: string, difficulty: string, extra: Record<string, unknown> = {}) =>
    Question.create({
      paperId, questionNumber: ++n, subject, examCategory: "JEE/NEET", standard: "11th", chapter, topic, source: "JEE MAIN 2022", difficulty,
      questionText: `${subject} ${topic} question ${n}`, optionA: "1", optionB: "2", optionC: "3", optionD: "4", correctAnswer: "A", answerType: "MCQ", explanation: `Solution ${n}`,
      ...extra,
    });
  for (const d of ["Easy", "Easy", "Easy", "Medium", "Medium", "Medium", "Hard", "Hard"]) await make("Physics", "Kinematics", "Projectile Motion", d);
  for (const d of ["Easy", "Easy", "Medium", "Medium", "Medium", "Hard"]) await make("Physics", "Laws of Motion", "Friction", d);
  for (const d of ["Easy", "Medium"]) await make("Physics", "Work Energy", "Power", d, { answerType: "Numerical", correctAnswer: "12.5", optionA: "", optionB: "", optionC: "", optionD: "" });
  for (const d of ["Easy", "Easy", "Easy", "Easy", "Medium", "Medium", "Hard"]) await make("Chemistry", "Mole Concept", "Moles", d);
  for (const d of ["Easy", "Easy", "Easy", "Easy", "Medium", "Medium", "Hard"]) await make("Mathematics", "Sets", "Venn Diagrams", d);
  // Never in Reels: an MCQ with an option missing, and a question from a book (not a past paper).
  ids.broken = String((await make("Physics", "Kinematics", "Projectile Motion", "Easy", { optionD: "" }))._id);
  ids.book = String((await make("Physics", "Kinematics", "Projectile Motion", "Easy", { source: "HC Verma" }))._id);
}

function req(method: string, path: string, who: string, body?: unknown) {
  return new NextRequest(`${BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${tokens[who]}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json(res: Response, status: number) {
  const body = await res.json();
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(body)}`);
  return body;
}

const next = async (who: string, count = 3, status = 200) => json(await m.next.GET(req("GET", `/api/reels/next?count=${count}`, who), {}), status);
const start = async (who: string, id: string, status = 200) => json(await m.start.POST(req("POST", "/api/reels/start", who, { id }), {}), status);
const leave = async (who: string, id: string, status = 200) => json(await m.leave.POST(req("POST", "/api/reels/leave", who, { id }), {}), status);
const answer = async (who: string, body: Record<string, unknown>, status = 200) => json(await m.answer.POST(req("POST", "/api/reels/answer", who, body), {}), status);
const rightOf = (c: Card) => (c.question.answerType === "Numerical" ? "12.5" : "A");
const wrongOf = (c: Card) => (c.question.answerType === "Numerical" ? "3" : "B");
const first = async (who: string): Promise<Card> => (await next(who, 1)).reels[0];
const totalOf = async (who: string) => ((await m.StudentEngagement.findOne({ studentId: ids[who] }).lean<{ totalXp: number }>())?.totalXp ?? 0);
/** Shows a card for `ms` and answers it. */
async function play(who: string, card: Card, body: Record<string, unknown>, ms = 10_000) {
  await start(who, card.id);
  tick(ms);
  return answer(who, { id: card.id, ...body });
}

before(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "reels_routes";
  process.env.JWT_SECRET = "reels-routes-jwt-secret-0123456789abcdef";
  m = await load();
  await m.db.connectDB();
  await Promise.all([m.XpEvent.init(), m.DailyActivity.init(), m.StudentEngagement.init(), m.PracticeAnswer.init(), m.ReelProfile.init(), m.ReelServe.init(), m.LeagueScore.init()]);
  m.serve.reelsEnv.now = () => new Date(clock);
  let seed32 = 11;
  m.serve.reelsEnv.random = () => ((seed32 = (seed32 * 16807) % 2147483647) - 1) / 2147483646;
  await seed();
});

after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await mongod?.stop();
});

describe("GET /api/reels/next", () => {
  test("students only; a program without a question bank gets none", async () => {
    await next("teacher", 3, 403);
    assert.deepEqual(await next("general"), { available: false, reason: "no-bank" });
  });

  test("three reels without their answers, never from the same topic twice in a row; asking again gives the same ones", async () => {
    const r = await next("s1");
    assert.equal(r.available, true);
    const cards: Card[] = r.reels;
    assert.equal(cards.length, 3);
    assert.equal(new Set(cards.map((c) => c.id)).size, 3);
    const text = JSON.stringify(cards);
    for (const secret of ["correctAnswer", "explanation", "Solution"]) assert.ok(!text.includes(secret), `a card carries ${secret}`);
    for (const c of cards) {
      assert.equal(c.status, "ready");
      assert.equal(c.msLeft, 60_000);
      assert.deepEqual(c.xp, m.rules.xpTable(c.difficulty));
      assert.ok(["Physics", "Chemistry", "Mathematics"].includes(c.subject));
    }
    for (let i = 1; i < cards.length; i++) assert.notEqual(`${cards[i].chapter}|${cards[i].topic}`, `${cards[i - 1].chapter}|${cards[i - 1].topic}`);
    assert.deepEqual((await next("s1")).reels.map((c: Card) => c.id), cards.map((c) => c.id));
    assert.ok(r.engagement?.enabled, "the progress header's numbers come along");
  });

  test("only complete past-year questions are served", async () => {
    const served = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const card = await first("s10");
      served.add(String((await m.ReelServe.findById(card.id).lean<{ questionId: unknown }>())!.questionId));
      await play("s10", card, { outcome: "skip" }, 5_000);
    }
    assert.ok(!served.has(ids.broken), "an MCQ with a missing option");
    assert.ok(!served.has(ids.book), "a question that isn't from a past paper");
  });
});

describe("the clock and the answer", () => {
  test("right within the minute: XP up with the speed bonus, the answer and solution from the server, kept as practice; answering again changes nothing", async () => {
    const card = await first("s2");
    assert.deepEqual(await start("s2", card.id), { id: card.id, status: "live", msLeft: 60_000 });
    tick(12_000);
    const r = await answer("s2", { id: card.id, selected: rightOf(card) });
    assert.equal(r.outcome, "right");
    assert.equal(r.correct, true);
    assert.equal(r.ms, 12_000);
    assert.equal(r.fast, true);
    assert.equal(r.planned, card.xp.right + 5);
    assert.equal(r.xp, r.planned);
    assert.equal(r.engagement.xpAwarded, r.planned);
    assert.equal(r.correctAnswer, rightOf(card));
    assert.match(r.explanation, /^Solution/);
    const serve = (await m.ReelServe.findById(card.id).lean<{ questionId: unknown; status: string }>())!;
    assert.equal(serve.status, "done");
    const saved = await m.PracticeAnswer.findOne({ studentId: ids.s2, questionId: serve.questionId }).lean<{ correct: boolean }>();
    assert.equal(saved?.correct, true, "kept as topic practice");

    tick(5_000);
    const again = await answer("s2", { id: card.id, selected: wrongOf(card) });
    assert.equal(again.outcome, "right");
    assert.equal(again.xp, r.xp);
    assert.equal(again.engagement.duplicate, true);
    assert.equal(await m.XpEvent.countDocuments({ key: `reel:${card.id}` }), 1);
    assert.equal(await totalOf("s2"), r.planned);
    assert.equal(r.stats.answered, 1);
    assert.equal(r.stats.rightRun, 1);
  });

  test("wrong takes XP away but never below 0; past the grace it's timed out; within it, it counts; a skip costs 2", async () => {
    let r = await play("s3", await first("s3"), { selected: "B" }, 8_000);
    assert.equal(r.outcome, "wrong");
    assert.ok(r.planned < 0);
    assert.equal(r.xp, 0, "nothing to take at 0 XP");
    assert.equal(r.engagement.breakdown.floored, true);
    assert.equal(await totalOf("s3"), 0);

    for (let i = 0; i < 2; i++) {
      const card = await first("s3");
      r = await play("s3", card, { selected: rightOf(card) }, 25_000);
      assert.equal(r.fast, false, "over 20 s: no bonus");
      assert.equal(r.xp, card.xp.right);
    }
    let before = await totalOf("s3");
    let card = await first("s3");
    r = await play("s3", card, { selected: rightOf(card) }, 66_000);
    assert.equal(r.outcome, "timeout", "more than 5 s past the minute");
    assert.equal(r.correct, null);
    assert.equal(r.xp, card.xp.wrong);
    assert.equal(await totalOf("s3"), before + card.xp.wrong);

    card = await first("s3");
    r = await play("s3", card, { selected: rightOf(card) }, 63_000);
    assert.equal(r.outcome, "right", "within the 5 s grace");

    before = await totalOf("s3");
    r = await play("s3", await first("s3"), { outcome: "skip" }, 3_000);
    assert.equal(r.outcome, "skip");
    assert.equal(r.xp, -2);
    assert.equal(await totalOf("s3"), before - 2);

    card = await first("s3");
    r = await play("s3", card, { outcome: "timeout" }, 60_000);
    assert.equal(r.outcome, "timeout");
    assert.equal(r.xp, card.xp.wrong);

    // A skip within the grace is a skip; past it, the time had run out.
    r = await play("s3", await first("s3"), { outcome: "skip" }, 63_000);
    assert.equal(r.outcome, "skip");
    card = await first("s3");
    r = await play("s3", card, { outcome: "skip" }, 66_000);
    assert.equal(r.outcome, "timeout", "a skip can't dodge the time-out");
    assert.equal(r.xp, card.xp.wrong);
  });

  test("an answer needs the reel on screen, and a real option", async () => {
    const card = await first("s9");
    await answer("s9", { id: card.id, selected: "A" }, 409);
    await start("s9", card.id);
    await answer("s9", { id: card.id, selected: card.question.answerType === "Numerical" ? "" : "E" }, 400);
    await answer("s9", { id: card.id, outcome: "later" }, 400);
    await answer("s2", { id: card.id, selected: "A" }, 404);
    await answer("s9", { id: "not-an-id", selected: "A" }, 404);
    tick(5_000);
    assert.equal((await answer("s9", { id: card.id, selected: rightOf(card) })).outcome, "right");
  });

  test("leaving sets a reel aside with no XP change; it comes back first with the time it had left, without the speed bonus", async () => {
    const card = await first("s4");
    await start("s4", card.id);
    tick(5_000);
    assert.deepEqual(await leave("s4", card.id), { id: card.id, status: "paused", msLeft: 55_000 });
    tick(10 * 60_000); // away for 10 minutes: the clock stands still
    assert.equal(await m.XpEvent.countDocuments({ key: `reel:${card.id}` }), 0);
    const back: Card[] = (await next("s4")).reels;
    assert.equal(back.length, 3);
    assert.equal(back[0].id, card.id);
    assert.equal(back[0].status, "paused");
    assert.equal(back[0].msLeft, 55_000);
    assert.equal((await start("s4", card.id)).msLeft, 55_000);
    tick(5_000);
    const r = await answer("s4", { id: card.id, selected: rightOf(card) });
    assert.equal(r.outcome, "right");
    assert.equal(r.ms, 10_000);
    assert.equal(r.fast, false, "it was set aside: no speed bonus");
    assert.equal(r.xp, card.xp.right);

    // Starting again (a double tap, the app coming back) never resets the clock.
    await start("s4", back[1].id);
    tick(15_000);
    assert.equal((await start("s4", back[1].id)).msLeft, 45_000);
    // Opening another one sets the live one aside.
    await start("s4", back[2].id);
    const other = (await m.ReelServe.findById(back[1].id).lean<{ status: string; usedMs: number; leaves: number }>())!;
    assert.deepEqual([other.status, other.usedMs, other.leaves], ["paused", 15_000, 1]);
  });

  test("a reel lost mid-question (no word from the app) is dropped with no XP change", async () => {
    const card = await first("s5");
    await start("s5", card.id);
    tick(70_000);
    const after: Card[] = (await next("s5", 1)).reels;
    assert.ok(!after.some((c) => c.id === card.id));
    assert.equal((await m.ReelServe.findById(card.id).lean<{ status: string }>())!.status, "dropped");
    assert.equal(await m.XpEvent.countDocuments({ key: `reel:${card.id}` }), 0);
    await answer("s5", { id: card.id, selected: "A" }, 409);
  });
});

describe("the mix and the level", () => {
  test("taught in class comes up, then a mistake due again; after 3 misses in a row the next questions are easier", async () => {
    // A fixed study plan with no weak topics, so weak places fall back to a mix.
    await m.ReelProfile.create({ studentId: ids.s6, tuitionId: ids.tuition, plan: { weak: [], strong: [], subjects: [] }, planAt: new Date(clock) });
    for (const [subject, chapter, topic] of [["Mathematics", "Sets", "Venn Diagrams"], ["Chemistry", "Mole Concept", "Moles"]]) {
      await m.SyllabusProgress.create({ tuitionId: ids.tuition, batchId: ids.batch, subject, standard: "11th", chapter, topic, coveredOn: new Date(clock - DAY), teacherId: ids.teacher });
    }
    const friction = (await m.Question.findOne({ topic: "Friction", difficulty: "Hard" }).lean<{ _id: unknown }>())!;
    await m.PracticeAnswer.create({ tuitionId: ids.tuition, studentId: ids.s6, questionId: friction._id, subject: "Physics", standard: "11th", chapter: "Laws of Motion", topic: "Friction", selected: "B", correct: false, answeredAt: new Date(clock - 2 * DAY) });

    const cards: Card[] = (await next("s6")).reels;
    assert.deepEqual(cards.map((c) => c.kind), ["mixed", "class", "mixed"]);
    assert.ok(["Sets", "Mole Concept"].includes(cards[1].chapter));
    assert.equal(cards[1].why, "Taught in class");
    for (const c of cards) assert.equal((await play("s6", c, { selected: wrongOf(c) }, 6_000)).outcome, "wrong");

    const easier: Card[] = (await next("s6")).reels;
    assert.equal(easier[0].kind, "due");
    assert.equal(easier[0].why, "A mistake to fix");
    assert.equal(String((await m.ReelServe.findById(easier[0].id).lean<{ questionId: unknown }>())!.questionId), String(friction._id));
    for (const c of easier.slice(1)) assert.equal(c.difficulty, "Easy", "a step easier after 3 misses in a row");
    // The stretch place waits while the student is struggling.
    assert.ok(easier.every((c) => c.kind !== "stretch"));
    const profile = (await m.ReelProfile.findOne({ studentId: ids.s6 }).lean<{ wrongRun: number; ratings: { subject: string; rating: number }[] }>())!;
    assert.equal(profile.wrongRun, 3);
    assert.ok(profile.ratings.every((r) => r.rating < 1000), "misses lower the rating");

    // Fixed: a right answer ends the run, and the mistake isn't due any more.
    const r = await play("s6", easier[0], { selected: "A" }, 6_000);
    assert.equal(r.outcome, "right");
    assert.equal((await m.PracticeAnswer.findOne({ studentId: ids.s6, questionId: friction._id }).lean<{ correct: boolean }>())!.correct, true);
    assert.equal((await m.ReelProfile.findOne({ studentId: ids.s6 }).lean<{ wrongRun: number }>())!.wrongRun, 0);
  });

  test("weak topics come first; the 3rd miss in a row swaps the waiting reels for easier ones", async () => {
    await m.ReelProfile.create({
      studentId: ids.s7, tuitionId: ids.tuition, planAt: new Date(clock),
      plan: { weak: [{ subject: "Physics", standard: "11th", chapter: "Kinematics", topic: "Projectile Motion", title: "Projectile Motion", understanding: "Developing", focus: true }], strong: [], subjects: [{ subject: "Physics", lean: "weak" }] },
    });
    const [c1, c2, c3]: Card[] = (await next("s7")).reels;
    assert.deepEqual([c1.kind, c1.chapter, c1.why], ["weak", "Kinematics", "Your weak topic"]);
    assert.equal((await m.ReelProfile.findOne({ studentId: ids.s7 }).lean<{ ratings: unknown[] }>())!.ratings.length, 0, "a rating is kept from the first answer");
    assert.equal((await m.ReelServe.findById(c1.id).lean<{ studentRating: number }>())!.studentRating, 900, "a weak subject starts at 900");
    await play("s7", c1, { selected: wrongOf(c1) }, 6_000);
    await play("s7", c2, { selected: wrongOf(c2) }, 6_000);
    const waiting: Card[] = (await next("s7")).reels;
    assert.equal(waiting[0].id, c3.id);
    const r = await play("s7", c3, { selected: wrongOf(c3) }, 6_000);
    assert.equal(r.requeue, true);
    assert.equal(await m.ReelServe.countDocuments({ _id: { $in: waiting.slice(1).map((c) => c.id) } }), 0, "the ones waiting go");
    const fresh: Card[] = (await next("s7")).reels;
    assert.equal(fresh.length, 3);
    assert.ok(fresh.every((c) => !waiting.some((w) => w.id === c.id)));
  });

  test("XP switched off for the tuition: reels still work, without XP", async () => {
    const card = await first("off");
    const r = await play("off", card, { selected: rightOf(card) }, 5_000);
    assert.equal(r.outcome, "right");
    assert.equal(r.xp, null);
    assert.deepEqual(r.engagement, { enabled: false });
  });
});

describe("XP that goes down", () => {
  let k = 0;
  const student = (who: string) => ({ _id: ids[who], tuitionId: ids.tuition, batchId: ids.batch });
  const give = (who: string, xp: number, extra: Record<string, unknown> = {}) => {
    tick(10_000);
    return m.award.award({ student: student(who), kind: "test.kind", key: `t:${++k}`, xp, at: new Date(clock), ...extra });
  };
  const enabled = (r: Awaited<ReturnType<typeof give>>) => {
    assert.ok(r.enabled);
    return r;
  };

  test("a loss comes off the total, the day and the league, never below 0; a level drops, and winning it back isn't a level-up", async () => {
    let r = enabled(await give("s8", 100));
    assert.equal(r.me.xp.level, 2);
    assert.ok(r.levelUp);
    assert.equal(r.me.today.goalMet, true);
    r = enabled(await give("s8", -7, { signed: true, kind: "reel.wrong" }));
    assert.equal(r.xpAwarded, -7);
    assert.equal(r.me.xp.total, 93);
    assert.equal(r.me.xp.level, 1);
    assert.deepEqual(r.levelDown, { from: 2, to: 1, title: r.me.xp.title });
    assert.equal(r.me.today.xp, 93);
    assert.equal(r.me.today.goalMet, true, "a goal already met stays met");
    assert.equal(r.me.streak.securedToday, true);
    r = enabled(await give("s8", 7));
    assert.equal(r.me.xp.level, 2);
    assert.equal(r.levelUp, null, "a level won back isn't a new level-up");
    r = enabled(await give("s8", 200));
    assert.equal(r.me.xp.level, 3);
    assert.equal(r.levelUp?.to, 3);
    const rows = () => m.LeagueScore.find({ studentId: ids.s8 }).lean<{ xp: number }[]>();
    assert.ok((await rows()).length >= 1);
    assert.ok((await rows()).every((row) => row.xp === 300), "the league counts the loss too");

    r = enabled(await give("s8", -1000, { signed: true, kind: "reel.wrong" }));
    assert.equal(r.xpAwarded, -300);
    assert.equal(r.breakdown?.floored, true);
    assert.equal(r.me.xp.total, 0);
    assert.equal(r.me.today.xp, 0);
    assert.ok((await rows()).every((row) => row.xp === 0));
    assert.equal(enabled(await give("s8", -5, { signed: true })).xpAwarded, 0);
    assert.equal(enabled(await give("s8", -50)).xpAwarded, 0, "an ordinary award never takes XP");
    assert.equal((await m.XpEvent.findOne({ studentId: ids.s8, xp: { $lt: 0 } }).sort({ at: 1 }).lean<{ xp: number }>())?.xp, -7, "the ledger keeps the loss");
  });

  test("losses come off the day's practice XP; once it's full, Reels change nothing either way", async () => {
    let r = enabled(await give("s9", 50, { practice: true }));
    const practiceXp = r.me.today.practiceXp;
    r = enabled(await give("s9", -7, { practice: true, signed: true }));
    assert.equal(r.me.today.practiceXp, practiceXp - 7);
    r = enabled(await give("s9", 1000, { practice: true }));
    assert.equal(r.me.today.practiceXp, r.me.today.practiceCap);
    const total = r.me.xp.total;
    r = enabled(await give("s9", -7, { practice: true, signed: true }));
    assert.equal(r.xpAwarded, 0);
    assert.equal(r.breakdown?.capped, true);
    r = enabled(await give("s9", 15, { practice: true, signed: true }));
    assert.equal(r.xpAwarded, 0);
    assert.equal(r.me.xp.total, total);
  });
});

describe("who can use Reels, and what the app can send", () => {
  /** One call as anyone (null: logged out): the status and the body. */
  async function callAs(token: string | null, route: "next" | "start" | "leave" | "answer", body: Record<string, unknown> = {}) {
    const path = route === "next" ? "/api/reels/next?count=1" : `/api/reels/${route}`;
    const r = new NextRequest(`${BASE}${path}`, {
      method: route === "next" ? "GET" : "POST",
      headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), "content-type": "application/json" },
      body: route === "next" ? undefined : JSON.stringify(body),
    });
    const res = route === "next" ? await m.next.GET(r, {}) : await { start: m.start, leave: m.leave, answer: m.answer }[route].POST(r, {});
    return { status: res.status, body: await res.json() };
  }
  const seconds = () => Math.floor(Date.now() / 1000);
  /** A login token for `subject`, signed with `secret`, that expires at `exp` (seconds). */
  const jwt = (subject: string, secret: string, exp: number) =>
    new SignJWT({ role: "student", tid: ids.tuition, v: 0 }).setProtectedHeader({ alg: "HS256" }).setSubject(subject).setIssuedAt(seconds() - 7200).setExpirationTime(exp).sign(new TextEncoder().encode(secret));
  /** What a refused call must leave alone: the reel's state and the XP it moved. */
  async function stateOf(id: string) {
    const s = await m.ReelServe.findById(id).lean<Record<string, unknown>>();
    return { status: s?.status, usedMs: s?.usedMs ?? 0, leaves: s?.leaves ?? 0, xp: s?.xp ?? null, events: await m.XpEvent.countDocuments({ key: `reel:${id}` }) };
  }
  const shown = (v: unknown) => String(JSON.stringify(v)).slice(0, 24);
  const BAD_IDS: unknown[] = [{ $gt: "" }, { $ne: null }, 12345, true, null, "", "x".repeat(10_000), "0123456789abcdef01234567 "];

  before(async () => {
    const { User, Tuition, auth } = m;
    const make = (email: string, role: string, tuitionId: unknown, extra: Record<string, unknown> = {}) =>
      User.create({ email, name: email, passwordHash: "x", role, tuitionId, emailVerified: true, ...extra });
    const other = await Tuition.create({ name: "Tuition B" });
    const student = { track: "JEE", standard: "11th" };
    const people: Record<string, Awaited<ReturnType<typeof make>>> = {
      me: await make("me@test.local", "student", ids.tuition, { ...student, batchId: ids.batch }),
      mate: await make("mate@test.local", "student", ids.tuition, { ...student, batchId: ids.batch }),
      elsewhere: await make("elsewhere@test.local", "student", other._id, student),
      owner: await make("owner@test.local", "tuition", ids.tuition),
      fresh: await make("fresh@test.local", "student", ids.tuition, { ...student, batchId: ids.batch, mustChangePassword: true }),
    };
    for (const [key, u] of Object.entries(people)) {
      tokens[key] = await auth.signToken(u);
      ids[key] = String(u._id);
    }
  });

  test("only the student, on their own reels: logged out, forged or expired is 401; a teacher, the owner or a login not set up is 403; anyone else on my reel gets 404", async () => {
    const card = (await callAs(tokens.me, "next")).body.reels[0] as Card;
    const untouched = await stateOf(card.id);
    const rows: [who: string, token: string | null, onNext: number, onMine: number][] = [
      ["logged out", null, 401, 401],
      ["a forged token", await jwt(ids.me, "not-the-server-secret-0123456789abcdef", seconds() + 3600), 401, 401],
      ["an expired token", await jwt(ids.me, process.env.JWT_SECRET!, seconds() - 60), 401, 401],
      ["a teacher", tokens.teacher, 403, 403],
      ["the tuition owner", tokens.owner, 403, 403],
      ["a student who must change the password first", tokens.fresh, 403, 403],
      ["a batchmate", tokens.mate, 200, 404],
      ["a student of another tuition", tokens.elsewhere, 200, 404],
    ];
    for (const [who, token, onNext, onMine] of rows) {
      assert.equal((await callAs(token, "next")).status, onNext, `${who} · next`);
      for (const route of ["start", "leave", "answer"] as const) {
        const res = await callAs(token, route, route === "answer" ? { id: card.id, selected: "A" } : { id: card.id });
        assert.equal(res.status, onMine, `${who} · ${route} on my reel`);
      }
    }
    assert.deepEqual(await stateOf(card.id), untouched, "none of them moved it");
    // The student: every route works on their own reel, and no answer shows before it's answered.
    for (const route of ["start", "leave", "start"] as const) {
      const res = await callAs(tokens.me, route, { id: card.id });
      assert.equal(res.status, 200, route);
      assert.doesNotMatch(JSON.stringify(res.body), /correctAnswer|explanation/, `${route}: no answer yet`);
    }
    tick(5_000);
    assert.equal((await callAs(tokens.me, "answer", { id: card.id, selected: rightOf(card) })).status, 200);
  });

  test("ids or answers of the wrong kind are refused and change nothing; XP, a verdict or a clock sent along is ignored", async () => {
    // Three reels, made an MCQ (answer A) and two numericals (answer 12.5) whatever was picked.
    const [a, b, c] = (await next("me", 3)).reels as Card[];
    const mcq = await m.Question.findOne({ answerType: "MCQ", optionD: "4", source: "JEE MAIN 2022" }).lean<{ _id: unknown }>();
    const num = await m.Question.findOne({ answerType: "Numerical" }).lean<{ _id: unknown }>();
    await m.ReelServe.updateOne({ _id: a.id }, { $set: { questionId: mcq!._id } });
    await m.ReelServe.updateMany({ _id: { $in: [b.id, c.id] } }, { $set: { questionId: num!._id } });

    await start("me", a.id);
    const live = await stateOf(a.id);
    for (const id of BAD_IDS) {
      for (const route of ["start", "leave", "answer"] as const) {
        const res = await callAs(tokens.me, route, route === "answer" ? { id, selected: "A" } : { id });
        assert.equal(res.status, 404, `${route} · id ${shown(id)}`);
      }
    }
    for (const selected of [{ $gt: "" }, { $ne: null }, ["A"], true, 1, "", "   ", "A".repeat(10_000), "E"]) {
      assert.equal((await callAs(tokens.me, "answer", { id: a.id, selected })).status, 400, `MCQ · ${shown(selected)}`);
    }
    for (const outcome of [{ $ne: null }, "right", "SKIP", ["skip"], 1]) {
      assert.equal((await callAs(tokens.me, "answer", { id: a.id, outcome })).status, 400, `outcome ${shown(outcome)}`);
    }
    assert.deepEqual(await stateOf(a.id), live, "still on screen, nothing moved");
    tick(5_000);
    assert.equal((await answer("me", { id: a.id, selected: "a" })).outcome, "right", "a small letter still counts");

    await start("me", b.id);
    const liveB = await stateOf(b.id);
    for (const selected of [{ $gt: "" }, {}, ["12.5"], true, "", "  "]) {
      assert.equal((await callAs(tokens.me, "answer", { id: b.id, selected })).status, 400, `numerical · ${shown(selected)}`);
    }
    assert.deepEqual(await stateOf(b.id), liveB, "not marked wrong, no XP taken");
    tick(5_000);
    const total = await totalOf("me");
    const wrong = await answer("me", { id: b.id, selected: "3", xp: 999, correct: true, fast: true, planned: 20, msLeft: 60_000, status: "done" });
    assert.equal(wrong.outcome, "wrong", "the server marks it");
    assert.ok(wrong.xp < 0, "a wrong answer never gains");
    assert.equal(await totalOf("me"), total + wrong.xp);

    await start("me", c.id);
    tick(5_000);
    assert.equal((await answer("me", { id: c.id, selected: 12.5 })).outcome, "right", "a number is a fine numerical answer");
  });

  test("one reel answered five times at once (a double tap, a retry): the first counts, all five get its result, the XP moves once", async () => {
    const card = await first("me");
    await start("me", card.id);
    tick(30_000);
    const total = await totalOf("me");
    const sent = [rightOf(card), wrongOf(card), rightOf(card), wrongOf(card), rightOf(card)];
    const results = await Promise.all(sent.map((selected) => callAs(tokens.me, "answer", { id: card.id, selected })));
    assert.deepEqual(results.map((r) => r.status), [200, 200, 200, 200, 200]);
    const [one] = results;
    for (const r of results) assert.deepEqual({ outcome: r.body.outcome, xp: r.body.xp }, { outcome: one.body.outcome, xp: one.body.xp });
    assert.ok((await m.XpEvent.countDocuments({ key: `reel:${card.id}` })) <= 1, "one XP event at most");
    assert.equal(await totalOf("me"), total + one.body.xp);
  });
});

describe("11 PM to 5 AM: Reels rest", () => {
  const HOUR = 3_600_000;
  /** Moves the server's clock on to the next hh:mm India time (UTC+5:30). */
  const toIst = (h: number, min = 0) => {
    const ist = 5.5 * HOUR;
    let t = Math.floor((clock + ist) / DAY) * DAY + (h * 60 + min) * 60_000 - ist;
    while (t <= clock) t += DAY;
    clock = t;
  };

  before(async () => {
    const u = await m.User.create({ email: "night@test.local", name: "night@test.local", passwordHash: "x", role: "student", tuitionId: ids.tuition, emailVerified: true, track: "JEE", standard: "11th", batchId: ids.batch });
    tokens.night = await m.auth.signToken(u);
    ids.night = String(u._id);
  });

  test("no new reels from 11 PM, for any student, until 5 AM; one already on the phone can still be answered; in the morning the one set aside comes back first", async () => {
    toIst(22, 59);
    const evening = await next("night", 2);
    assert.equal(evening.reels.length, 2);
    const [a, b]: Card[] = evening.reels;
    tick(30_000);
    await start("night", a.id);

    toIst(23, 0); // 30 s into the first reel
    const opensAt = new Date(clock + 6 * HOUR).toISOString();
    const made = await m.ReelServe.countDocuments({ studentId: ids.night });
    for (const who of ["night", "s1", "off"]) assert.deepEqual(await next(who), { available: false, reason: "night", opensAt, opensInMs: 6 * HOUR }, who);
    assert.equal(await m.ReelServe.countDocuments({ studentId: ids.night }), made, "no reel is made at night");
    // Who may ask, and a program with no bank, still come first.
    await next("teacher", 3, 403);
    assert.deepEqual(await next("general"), { available: false, reason: "no-bank" });

    // The reel on screen at 11 is answered as usual, and its XP counts.
    tick(10_000);
    const total = await totalOf("night");
    const r = await answer("night", { id: a.id, selected: rightOf(a) });
    assert.equal(r.outcome, "right");
    assert.ok(r.xp > 0);
    assert.equal(await totalOf("night"), total + r.xp);
    // So can the next one on the phone; set aside, it keeps the time it had left.
    await start("night", b.id);
    tick(15_000);
    assert.equal((await leave("night", b.id)).status, "paused");

    toIst(4, 59);
    assert.deepEqual(await next("night"), { available: false, reason: "night", opensAt, opensInMs: 60_000 });

    toIst(5, 0);
    const morning = await next("night");
    assert.equal(morning.available, true);
    assert.equal(morning.reels.length, 3);
    assert.equal(morning.reels[0].id, b.id, "the reel set aside comes first");
    assert.equal(morning.reels[0].status, "paused");
    assert.equal(morning.reels[0].msLeft, 45_000);
  });
});
