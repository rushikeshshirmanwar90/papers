// "Learn & check" (XP_LEVELS_LEADERBOARD_PLAN.md §6): no XP for opening an explanation; after it,
// three distinct check answers of that topic the same IST day earn the bonus once (rules v2 only).
// In-memory MongoDB. Run with: npm test
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server";

let mongod: MongoMemoryReplSet;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    db: await import("@/lib/db"),
    check: await import("@/lib/engagement/learn-check"),
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    XpEvent: (await import("@/models/XpEvent")).default,
    DailyActivity: (await import("@/models/DailyActivity")).default,
    StudentEngagement: (await import("@/models/StudentEngagement")).default,
    LearnCheck: (await import("@/models/LearnCheck")).default,
  };
}

const CELL = JSON.stringify(["unversioned:NEET", "Chemistry", "12", "Electrochemistry", "Nernst equation and ECS", ""]);
const at = (day: number, hh = 12) => new Date(Date.UTC(2026, 10, 9 + day, hh) - 5.5 * 3600 * 1000);
const q = (n: number, topic = "Nernst equation and ECS") => ({ _id: `q${n}`, chapter: "Electrochemistry", topic });
let v2 = "", v1 = "";
const student = async (tid: string) => ({ _id: String((await m.User.create({ email: `lc${Math.random()}@t.local`, name: "L", passwordHash: "x", role: "student", tuitionId: tid, emailVerified: true }))._id), tuitionId: tid, batchId: null });

before(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "learn_check";
  m = await load();
  await m.db.connectDB();
  await Promise.all([m.XpEvent.init(), m.DailyActivity.init(), m.StudentEngagement.init(), m.LearnCheck.init()]);
  v2 = String((await m.Tuition.create({ name: "V2", engagement: { enabled: true, rulesVersion: 2 } }))._id);
  v1 = String((await m.Tuition.create({ name: "V1" }))._id);
});

after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await mongod?.stop();
});

test("the cell id gives the chapter and topic; anything else is not a cell", () => {
  assert.deepEqual(m.check.nodeOfCell(CELL), { chapter: "Electrochemistry", topic: "Nernst equation and ECS" });
  assert.equal(m.check.nodeOfCell("not json"), null);
  assert.equal(m.check.nodeOfCell(JSON.stringify(["a", "b"])), null);
});

test("without opening the explanation first, answers don't count", async () => {
  const s = await student(v2);
  assert.equal(await m.check.learnCheckAnswer(s, CELL, q(1), at(0)), null);
});

test("three distinct answers of the topic after opening it: +15 once; repeats and other topics don't count", async () => {
  const s = await student(v2);
  await m.check.markLearnOpened(s, CELL, at(0, 10));
  assert.equal(await m.check.learnCheckAnswer(s, CELL, q(1, "Corrosion"), at(0, 11)), null, "another topic");
  assert.deepEqual(await m.check.learnCheckAnswer(s, CELL, q(1), at(0, 11)), { answered: 1, needed: 3, done: false, engagement: null });
  assert.equal((await m.check.learnCheckAnswer(s, CELL, q(1), at(0, 11)))?.answered, 1, "the same question twice counts once");
  assert.equal((await m.check.learnCheckAnswer(s, CELL, q(2), at(0, 11)))?.answered, 2);
  const third = await m.check.learnCheckAnswer(s, CELL, q(3), at(0, 11));
  assert.equal(third?.done, true);
  assert.ok(third?.engagement?.enabled);
  assert.equal(third.engagement.xpAwarded, 15);
  const fourth = await m.check.learnCheckAnswer(s, CELL, q(4), at(0, 12));
  assert.deepEqual(fourth, { answered: 3, needed: 3, done: true, engagement: null }, "the bonus comes once a day");
  assert.equal(await m.XpEvent.countDocuments({ studentId: s._id, kind: "learn.check" }), 1);
});

test("the next day needs a new opening; v1 tuitions complete the check with no bonus", async () => {
  const s = await student(v2);
  await m.check.markLearnOpened(s, CELL, at(0));
  assert.equal(await m.check.learnCheckAnswer(s, CELL, q(1), at(1)), null, "opened yesterday");
  const old = await student(v1);
  await m.check.markLearnOpened(old, CELL, at(0));
  for (const n of [1, 2]) await m.check.learnCheckAnswer(old, CELL, q(n), at(0));
  assert.deepEqual(await m.check.learnCheckAnswer(old, CELL, q(3), at(0)), { answered: 3, needed: 3, done: true, engagement: null });
  assert.equal(await m.XpEvent.countDocuments({ studentId: old._id }), 0);
});

test("opening twice the same day keeps one check", async () => {
  const s = await student(v2);
  await Promise.all([m.check.markLearnOpened(s, CELL, at(0)), m.check.markLearnOpened(s, CELL, at(0))]);
  assert.equal(await m.LearnCheck.countDocuments({ studentId: s._id }), 1);
});
