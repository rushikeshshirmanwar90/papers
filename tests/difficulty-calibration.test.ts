// Question difficulty from first-try answers (src/lib/difficulty, XP_LEVELS_LEADERBOARD_PLAN.md §3):
// guess correction, smoothing toward the label, bands and hysteresis, the evidence from practice,
// self-assessments and tests, the write, and XP v2 paying by the calibrated difficulty.
// In-memory MongoDB. Run with: npm test
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { bandOf, calibrate, effectiveDifficulty, solvedShare } from "@/lib/difficulty/calibrate";

describe("calibrate (pure)", () => {
  test("MCQ guessing is taken out; Numerical answers can't be guessed", () => {
    assert.equal(solvedShare(25, 100, "MCQ"), 0, "a quarter right is chance");
    assert.equal(solvedShare(100, 100, "MCQ"), 1);
    assert.equal(solvedShare(10, 100, "MCQ"), 0, "never below 0");
    assert.ok(Math.abs(solvedShare(55, 100, "MCQ") - 0.4) < 1e-9);
    assert.equal(solvedShare(55, 100, "Numerical"), 0.55);
  });

  test("hysteresis: moving into a band needs 0.05 past its line, staying needs 0.05 short", () => {
    assert.equal(bandOf(0.68, "Medium"), "Medium", "0.68 is not 0.05 past 0.65");
    assert.equal(bandOf(0.7, "Medium"), "Easy");
    assert.equal(bandOf(0.61, "Easy"), "Easy");
    assert.equal(bandOf(0.59, "Easy"), "Medium");
    assert.equal(bandOf(0.37, "Medium"), "Medium");
    assert.equal(bandOf(0.34, "Medium"), "Hard");
    assert.equal(bandOf(0.44, "Hard"), "Hard");
    assert.equal(bandOf(0.46, "Hard"), "Medium");
  });

  test("below 30 answers the label stays; the label is worth 20 answers", () => {
    const few = calibrate({ right: 29, answers: 29, answerType: "Numerical", label: "Hard" });
    assert.equal(few.difficulty, "Hard");
    assert.equal(few.calibrated, false);
    const many = calibrate({ right: 100, answers: 100, answerType: "Numerical", label: "Hard" });
    assert.equal(many.difficulty, "Easy");
    assert.equal(many.solveRate, Math.round(((100 + 20 * 0.35) / 120) * 1000) / 1000);
  });

  test("a 'Hard' label that students find easy, and an 'Easy' one they find hard", () => {
    assert.equal(calibrate({ right: 85, answers: 100, answerType: "MCQ", label: "Hard" }).difficulty, "Easy");
    assert.equal(calibrate({ right: 35, answers: 100, answerType: "MCQ", label: "Easy" }).difficulty, "Hard");
    assert.equal(calibrate({ right: 60, answers: 40, answerType: "MCQ", label: "Medium" }).difficulty === undefined, false);
  });

  test("a missing label counts as Medium; the previous calibration starts the hysteresis", () => {
    assert.equal(calibrate({ right: 0, answers: 0, label: "" }).difficulty, "Medium");
    // ~0.62 smoothed: Easy stays Easy, Medium stays Medium.
    const input = { right: 74, answers: 100, answerType: "MCQ", label: "Medium" };
    assert.equal(calibrate({ ...input, previous: "Easy" }).difficulty, "Easy");
    assert.equal(calibrate(input).difficulty, "Medium");
  });

  test("effectiveDifficulty: the calibrated band when calibrated, else the label", () => {
    assert.equal(effectiveDifficulty({ difficulty: "Hard", calibration: { difficulty: "Easy", calibrated: true } }), "Easy");
    assert.equal(effectiveDifficulty({ difficulty: "Hard", calibration: { difficulty: "Hard", calibrated: false } }), "Hard");
    assert.equal(effectiveDifficulty({ difficulty: "Medium" }), "Medium");
  });
});

// ─── the evidence and the write ─────────────────────────────────────────────

let mongod: MongoMemoryReplSet;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    db: await import("@/lib/db"),
    run: await import("@/lib/difficulty/run"),
    evidence: await import("@/lib/difficulty/evidence"),
    rules: await import("@/lib/engagement/rules"),
    mongoose: (await import("mongoose")).default,
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    XpEvent: (await import("@/models/XpEvent")).default,
    DailyActivity: (await import("@/models/DailyActivity")).default,
    StudentEngagement: (await import("@/models/StudentEngagement")).default,
  };
}

before(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "difficulty_calibration";
  process.env.JWT_SECRET = "difficulty-calibration-jwt-secret-0123456789";
  m = await load();
  await m.db.connectDB();
  await Promise.all([m.XpEvent.init(), m.DailyActivity.init(), m.StudentEngagement.init()]);
});

after(async () => {
  await m.mongoose.disconnect();
  await mongod?.stop();
});

describe("evidence and calibrateAll", () => {
  test("first tries from practice (ledger), self-assessments and tests add up per bank question", async () => {
    const db = m.mongoose.connection.db!;
    const { ObjectId } = m.mongoose.Types;
    const hardButEasy = new ObjectId(), easyButHard = new ObjectId(), fewAnswers = new ObjectId(), bonus = new ObjectId();
    await db.collection("questions").insertMany([
      { _id: hardButEasy, difficulty: "Hard", answerType: "MCQ", subject: "Physics", standard: "11th", chapter: "Units and Measurements", topic: "Units" },
      { _id: easyButHard, difficulty: "Easy", answerType: "Numerical", subject: "Physics", standard: "11th", chapter: "Units and Measurements", topic: "Measurement" },
      { _id: fewAnswers, difficulty: "Medium", answerType: "MCQ", subject: "Chemistry" },
      { _id: bonus, difficulty: "Medium", answerType: "Bonus", subject: "Chemistry" },
    ]);
    const ledger = (qid: unknown, right: boolean, extra: Record<string, unknown> = {}) => ({
      key: `k${Math.random()}`, studentId: new ObjectId(), tuitionId: new ObjectId(), kind: right ? "practice.correct" : "practice.wrong",
      xp: right ? 20 : 2, date: "2026-12-01", weekKey: "2026-W49", meta: { questionId: String(qid) }, at: new Date(), ...extra,
    });
    // hardButEasy: 30 practice first tries, 27 right, plus 4 that don't count (speed guard, v1 zero XP).
    await db.collection("xpevents").insertMany([
      ...Array.from({ length: 30 }, (_, i) => ledger(hardButEasy, i < 27)),
      ledger(hardButEasy, false, { rulesVersion: 2, breakdown: { speedGuard: true }, xp: 0 }),
      ledger(hardButEasy, false, { xp: 0 }),
      ledger(hardButEasy, true, { kind: "mistake.fixed" }),
      ...Array.from({ length: 5 }, () => ledger(fewAnswers, true)),
    ]);
    // easyButHard: 20 self-assessment answers (4 right) and 20 test answers (4 right); skipped ones don't count.
    const copies = [{ sourceId: easyButHard }, { sourceId: null }];
    await db.collection("selfassessments").insertMany(
      Array.from({ length: 20 }, (_, i) => ({ submittedAt: new Date(), questions: copies, answers: [{ index: 0, selected: "4", correct: i < 4 }, { index: 1, selected: "", correct: null }] }))
    );
    const testId = new ObjectId();
    await db.collection("testrooms").insertOne({ _id: testId, questions: [{ sourceId: bonus }, { sourceId: easyButHard }] });
    await db.collection("testattempts").insertMany(
      Array.from({ length: 20 }, (_, i) => ({ testId, submittedAt: new Date(), answers: [{ index: 1, selected: "7", correct: i < 4 }, { index: 0, selected: null, correct: null }] }))
    );
    await db.collection("testattempts").insertOne({ testId, submittedAt: null, answers: [{ index: 1, selected: "7", correct: true }] });

    const tallies = await m.evidence.collectFirstTries(db);
    assert.deepEqual(tallies.get(String(hardButEasy)), { right: 27, answers: 30 });
    assert.deepEqual(tallies.get(String(easyButHard)), { right: 8, answers: 40 });

    const dry = await m.run.calibrateAll(db);
    assert.equal(dry.written, 0);
    assert.equal(dry.calibrated, 2);
    // 30–40 answers against a label worth 20: each moves one band (to Medium), not two.
    assert.deepEqual(dry.moves, { "Hard→Medium": 1, "Easy→Medium": 1 });
    assert.equal((await db.collection("questions").countDocuments({ calibration: { $exists: true } })), 0, "a report writes nothing");

    const wet = await m.run.calibrateAll(db, { write: true });
    assert.equal(wet.written, 3, "the two calibrated questions and the one with too few answers (stats only); Bonus is skipped");
    const stored = await db.collection("questions").findOne({ _id: hardButEasy });
    assert.equal(stored?.difficulty, "Hard", "the label never changes");
    assert.equal(stored?.calibration.difficulty, "Medium");
    assert.equal(stored?.calibration.calibrated, true);
    assert.equal((await db.collection("questions").findOne({ _id: fewAnswers }))?.calibration.calibrated, false);
    assert.equal((await m.run.calibrateAll(db, { write: true })).written, 0, "nothing changed: nothing written again");
  });

  test("XP v2 pays by the calibrated difficulty; v1 keeps the label", async () => {
    const v2 = String((await m.Tuition.create({ name: "V2", engagement: { enabled: true, rulesVersion: 2 } }))._id);
    const v1 = String((await m.Tuition.create({ name: "V1" }))._id);
    const student = async (tid: string) => ({ _id: String((await m.User.create({ email: `c${Math.random()}@t.local`, name: "C", passwordHash: "x", role: "student", tuitionId: tid, emailVerified: true }))._id), tuitionId: tid, batchId: null });
    const question = { _id: "qcal", difficulty: "Hard", calibration: { difficulty: "Easy", calibrated: true } };
    const at = new Date(Date.UTC(2026, 10, 9, 6, 30));
    const a = await m.rules.practiceEngagement(await student(v2), question, { correct: true, prev: null }, at);
    const b = await m.rules.practiceEngagement(await student(v1), question, { correct: true, prev: null }, at);
    assert.ok(a?.enabled && b?.enabled);
    assert.equal(a.xpAwarded, 10, "v2: calibrated Easy");
    assert.deepEqual(a.breakdown, { difficulty: "Easy", correct: true, level: 1, levelFactor: 1, calibrated: true, label: "Hard", base: 10 });
    assert.equal(b.xpAwarded, 20, "v1: the Hard label, 10 × 2");
  });
});
