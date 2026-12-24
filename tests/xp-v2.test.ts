// XP and levels v2 (XP_LEVELS_LEADERBOARD_PLAN.md §4–§5): the difficulty × level table, the
// guess guard, fixed mistakes, self-assessments, the v2 curve and titles, and the engine on a
// tuition switched to rulesVersion 2 next to one still on v1. In-memory MongoDB.
// Run with: npm test
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { earnTable, levelFactorOf } from "@/lib/engagement/config";
import { levelForXp, levelsFor, nextTitleOf, stepV2, titleOf, xpForLevel } from "@/lib/engagement/levels";
import { firstTryXp, mistakeFixedXp } from "@/lib/engagement/rules";

const v2 = (level: number, msSinceLastAnswer: number | null = null) => ({ version: 2 as const, level, msSinceLastAnswer });
const v1 = { version: 1 as const, level: 1, msSinceLastAnswer: null };

describe("XP table (pure)", () => {
  test("first try, right, by difficulty and level band; Hard never shrinks", () => {
    const right = (d: string, level: number) => firstTryXp(d, true, v2(level)).xp;
    assert.deepEqual([1, 10, 11, 20, 21, 30, 31, 60].map((l) => right("Easy", l)), [10, 10, 8, 8, 6, 6, 4, 4]);
    assert.deepEqual([1, 10, 11, 20, 21, 30, 31, 60].map((l) => right("Medium", l)), [16, 16, 16, 16, 14, 14, 12, 12]);
    assert.deepEqual([1, 15, 25, 60].map((l) => right("Hard", l)), [24, 24, 24, 24]);
  });

  test("first try, wrong: 2 · 3 · 4 at any level; unknown difficulty counts as Easy", () => {
    assert.deepEqual(["Easy", "Medium", "Hard", "", null].map((d) => firstTryXp(d, false, v2(40)).xp), [2, 3, 4, 2, 2]);
    assert.equal(firstTryXp(undefined, true, v2(1)).xp, 10);
  });

  test("a Medium or Hard answer within 5 s of the previous one earns at most the Easy amount", () => {
    const quick = firstTryXp("Hard", true, v2(25, 3000));
    assert.equal(quick.xp, 6);
    assert.equal(quick.breakdown?.guessGuard, true);
    assert.equal(firstTryXp("Hard", true, v2(25, 6000)).xp, 24);
    assert.equal(firstTryXp("Easy", true, v2(1, 1000)).xp, 10, "the guess guard is for Medium and Hard only");
  });

  test("the breakdown says how the XP was made", () => {
    assert.deepEqual(firstTryXp("Medium", true, v2(23)).breakdown, { difficulty: "Medium", correct: true, level: 23, levelFactor: 0.9 });
  });

  test("v1 is unchanged: 10 × difficulty, wrong 2, mistake 15", () => {
    assert.deepEqual(["Easy", "Medium", "Hard"].map((d) => firstTryXp(d, true, v1).xp), [10, 15, 20]);
    assert.equal(firstTryXp("Hard", false, v1).xp, 2);
    assert.equal(mistakeFixedXp("Hard", v1).xp, 15);
  });

  test("fixed mistakes: 10 · 15 · 20, never level-scaled", () => {
    assert.deepEqual(["Easy", "Medium", "Hard"].map((d) => mistakeFixedXp(d, v2(45)).xp), [10, 15, 20]);
  });

  test("level factor bands", () => {
    assert.equal(levelFactorOf(10, "Easy"), 1);
    assert.equal(levelFactorOf(11, "Easy"), 0.8);
    assert.equal(levelFactorOf(31, "Medium"), 0.75);
    assert.equal(levelFactorOf(99, "Hard"), 1);
  });
});

describe("earn table (what the app shows)", () => {
  test("v2 at level 25: Easy and Medium scaled, Hard full; the same numbers firstTryXp pays", () => {
    const t = earnTable(2, 25);
    assert.deepEqual(t.practice, [
      { difficulty: "Easy", right: 6, full: 10, wrong: 2 },
      { difficulty: "Medium", right: 14, full: 16, wrong: 3 },
      { difficulty: "Hard", right: 24, full: 24, wrong: 4 },
    ]);
    for (const row of t.practice) assert.equal(row.right, firstTryXp(row.difficulty, true, v2(25)).xp);
    assert.deepEqual([t.test, t.learnCheck, t.practicePerDay, t.selfMax], [80, 15, 300, 120]);
  });
  test("v1: the old flat numbers, no Learn & check bonus", () => {
    const t = earnTable(1, 25);
    assert.deepEqual(t.practice.map((r) => r.right), [10, 15, 20]);
    assert.equal(t.learnCheck, null);
    assert.equal(t.practicePerDay, 400);
  });
  test("next title", () => {
    assert.deepEqual(nextTitleOf(1), { title: "Molecule", level: 5 });
    assert.deepEqual(nextTitleOf(12), { title: "Catalyst", level: 15 });
    assert.equal(nextTitleOf(55), null);
  });
});

describe("levels v2 (pure)", () => {
  const L = levelsFor(2);

  test("totals from the plan", () => {
    assert.deepEqual([1, 2, 5, 10, 15, 20, 25, 30, 40, 50].map((l) => L.xpForLevel(l)), [0, 50, 350, 1350, 3350, 6600, 11350, 17975, 40225, 77475]);
    assert.deepEqual([1, 9, 10, 19, 20, 29, 30, 31].map(stepV2), [50, 250, 300, 750, 800, 1475, 1550, 1700]);
  });

  test("levelForXp is the exact inverse at every boundary", () => {
    for (let level = 1; level <= 80; level++) {
      assert.equal(L.levelForXp(L.xpForLevel(level)), level, `start of L${level}`);
      if (level > 1) assert.equal(L.levelForXp(L.xpForLevel(level) - 1), level - 1, `just below L${level}`);
    }
    assert.equal(L.levelForXp(-5), 1);
  });

  test("switching to v2 never lowers a level", () => {
    for (let xp = 0; xp <= 200000; xp += 37) assert.ok(L.levelForXp(xp) >= levelForXp(xp), `at ${xp} XP`);
    assert.equal(L.levelForXp(xpForLevel(5)), 8, "v1 L5 (1,000 XP) is v2 L8");
  });

  test("titles", () => {
    assert.deepEqual([1, 4, 5, 10, 15, 20, 29, 30, 40, 50, 59, 60, 75].map(titleOf), [
      "Atom", "Atom", "Molecule", "Compound", "Catalyst", "Reactor", "Reactor", "Quantum", "Nova", "Supernova", "Supernova", "Supernova ★1", "Supernova ★2",
    ]);
    assert.deepEqual(L.levelProgress(400), { level: 5, title: "Molecule", levelStartXp: 350, nextLevelXp: 500, intoLevel: 50, toNext: 100, progress: 50 / 150 });
  });
});

// ─── the engine on a v2 tuition ──────────────────────────────────────────────

let mongod: MongoMemoryReplSet;
let m: Awaited<ReturnType<typeof load>>;
let v2Tuition = "";
let v1Tuition = "";
let n = 0;

async function load() {
  return {
    db: await import("@/lib/db"),
    award: await import("@/lib/engagement/award"),
    rules: await import("@/lib/engagement/rules"),
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    XpEvent: (await import("@/models/XpEvent")).default,
    DailyActivity: (await import("@/models/DailyActivity")).default,
    StudentEngagement: (await import("@/models/StudentEngagement")).default,
  };
}

async function student(tid: string) {
  const u = await m.User.create({ email: `x${++n}@test.local`, name: `X${n}`, passwordHash: "x", role: "student", tuitionId: tid, emailVerified: true });
  return { _id: String(u._id), tuitionId: tid, batchId: null };
}

/** IST noon on Monday 2026-11-09 plus `s` seconds. */
const at = (s: number) => new Date(Date.UTC(2026, 10, 9, 6, 30, s));
let q = 0;
const answer = (s: Awaited<ReturnType<typeof student>>, difficulty: string, correct: boolean, when: Date) =>
  m.rules.practiceEngagement(s, { _id: `q${++q}`, difficulty }, { correct, prev: null }, when);
const ok = <T,>(r: T | null) => {
  assert.ok(r && (r as { enabled?: boolean }).enabled, "expected an enabled result");
  return r as Extract<T, { enabled: true }>;
};

before(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "xp_v2";
  process.env.JWT_SECRET = "xp-v2-jwt-secret-0123456789abcdef0123";
  m = await load();
  await m.db.connectDB();
  await Promise.all([m.XpEvent.init(), m.DailyActivity.init(), m.StudentEngagement.init()]);
  v2Tuition = String((await m.Tuition.create({ name: "V2", engagement: { enabled: true, rulesVersion: 2 } }))._id);
  v1Tuition = String((await m.Tuition.create({ name: "V1" }))._id);
});

after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await mongod?.stop();
});

describe("engine, rules v2", () => {
  test("a Medium first try pays 16 on v2 and 15 on v1; the ledger keeps the rules and breakdown", async () => {
    const a = await student(v2Tuition), b = await student(v1Tuition);
    assert.equal(ok(await answer(a, "Medium", true, at(0))).xpAwarded, 16);
    assert.equal(ok(await answer(b, "Medium", true, at(0))).xpAwarded, 15);
    const entry = await m.XpEvent.findOne({ studentId: a._id }).lean<{ rulesVersion: number; breakdown: Record<string, unknown> }>();
    assert.equal(entry?.rulesVersion, 2);
    assert.deepEqual(entry?.breakdown, { difficulty: "Medium", correct: true, level: 1, levelFactor: 1, base: 16 });
    assert.deepEqual(ok(await answer(a, "Hard", false, at(30))).breakdown, { difficulty: "Hard", correct: false, base: 4 }, "the response carries the breakdown for the app");
    const old = await m.XpEvent.findOne({ studentId: b._id }).lean<{ rulesVersion: number }>();
    assert.equal(old?.rulesVersion, 1);
  });

  test("the level factor uses the student's level before the answer", async () => {
    const s = await student(v2Tuition);
    await m.award.award({ student: s, kind: "test.kind", key: `seed:${s._id}`, xp: levelsFor(2).xpForLevel(25), at: at(0) });
    const r = ok(await answer(s, "Easy", true, at(20)));
    assert.equal(r.xpAwarded, 6);
    assert.equal(r.me.xp.level, 25);
    assert.equal(r.me.xp.title, "Reactor");
  });

  test("levels and the practice cap follow v2 in the snapshot; a level-up is reported", async () => {
    const s = await student(v2Tuition);
    const first = ok(await answer(s, "Hard", true, at(0)));
    assert.equal(first.me.today.practiceCap, 300);
    assert.equal(first.levelUp, null, "24 XP is still level 1");
    assert.equal(ok(await answer(s, "Hard", true, at(10))).levelUp, null, "48 XP: level 2 starts at 50");
    const third = ok(await answer(s, "Hard", true, at(20)));
    assert.deepEqual(third.levelUp, { from: 1, to: 2, title: "Atom" });
    assert.equal(third.me.xp.level, 2);
  });

  test("practice XP stops at 300 a day on v2", async () => {
    const s = await student(v2Tuition);
    let total = 0;
    for (let i = 0; i < 20; i++) total += ok(await answer(s, "Hard", true, at(i * 10))).xpAwarded;
    assert.equal(total, 300);
    const day = await m.DailyActivity.findOne({ studentId: s._id }).lean<{ practiceXp: number }>();
    assert.equal(day?.practiceXp, 300);
    const capped = await m.XpEvent.findOne({ studentId: s._id, xp: { $lt: 24 } }).lean<{ breakdown: Record<string, unknown> }>();
    assert.equal(capped?.breakdown.capped, true);
  });

  test("the guess guard applies to quick Medium/Hard answers", async () => {
    const s = await student(v2Tuition);
    await answer(s, "Easy", true, at(0));
    const quick = ok(await answer(s, "Hard", true, at(3)));
    assert.equal(quick.xpAwarded, 10);
  });

  test("self-assessment: 2 · 3 · 4 per attempted question by difficulty, at most 120", async () => {
    const s = await student(v2Tuition);
    const questions = [{ difficulty: "Easy" }, { difficulty: "Medium" }, { difficulty: "Hard" }, { difficulty: "Hard" }];
    const answers = [{ index: 0, selected: "A" }, { index: 1, selected: "B" }, { index: 2, selected: "" }, { index: 3, selected: "C" }];
    const r = ok(await m.rules.selfAssessmentEngagement(s, { _id: "sa1", submittedAt: at(0), answers, questions }, at(0)));
    assert.equal(r.xpAwarded, 2 + 3 + 4);
    const many = Array.from({ length: 40 }, (_, i) => ({ index: i, selected: "A" }));
    const big = ok(await m.rules.selfAssessmentEngagement(await student(v2Tuition), { _id: "sa2", submittedAt: at(0), answers: many, questions: many.map(() => ({ difficulty: "Hard" })) }, at(0)));
    assert.equal(big.xpAwarded, 120);
  });
});
