// Chapters and topics the JEE/NEET syllabus dropped (src/lib/exam-scope.ts):
// never in the syllabus, coverage or practice pools, and their learning page
// gets a status. The questions themselves stay in the bank. In-memory MongoDB.
// Run with: npm test
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";

let mongod: MongoMemoryServer;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  const [scope, syllabus, pyq, learning, db] = await Promise.all([
    import("@/lib/exam-scope"),
    import("@/lib/syllabus"),
    import("@/lib/pyq"),
    import("@/lib/syllabus-mapping/learning"),
    import("@/lib/db"),
  ]);
  return { scope, syllabus, pyq, learning, db, Question: (await import("@/models/Question")).default };
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "exam_scope_test";
  m = await load();
  await m.db.connectDB();
  const paperId = new (await import("mongoose")).Types.ObjectId();
  let n = 0;
  const q = (standard: string, chapter: string, topic: string, source: string) => ({
    paperId, questionNumber: ++n, subject: "Chemistry", examCategory: "JEE/NEET", standard, chapter, topic, source,
    questionText: `Question ${n}`, optionA: "1", optionB: "2", optionC: "3", optionD: "4", correctAnswer: "A", answerType: "MCQ",
  });
  await m.Question.insertMany([
    q("12th", "Solid State", "Crystal packing", "JEE MAIN 2019"), // dropped chapter
    q("12th", "Solid State", "Crystal packing", ""),
    q("11th", "States of Matter", "Real gases and Vander waal’s equation", "JEE MAIN 2020"), // dropped topic
    q("11th", "States of Matter", "Ideal gas equation and Related gas laws", "JEE MAIN 2024"), // kept topic of the same chapter
    q("11th", "States of Matter", "Ideal gas equation and Related gas laws", ""),
    q("12th", "Surface Chemistry", "Mix Examples-Surface Chemistry", "JEE MAIN 2021"),
    q("12th", "Surface Chemistry", "Adsorption and Adsorption isotherm", "JEE MAIN 2024"),
    q("11th", "1 Equilibrium: Chemical Equilibrium", "Le Chatelier", "JEE MAIN 2023"),
  ]);
});

after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await mongod?.stop();
});

test("outOfSyllabus: whole chapters, listed topics only, any case and spacing", () => {
  const { outOfSyllabus } = m.scope;
  assert.equal(outOfSyllabus("12th", "Solid State", "Crystal packing"), true);
  assert.equal(outOfSyllabus("12th", " solid state ", ""), true);
  assert.equal(outOfSyllabus("12th", "Solid State"), true);
  assert.equal(outOfSyllabus("11th", "Solid State", "Crystal packing"), false, "another class's chapter of that name is not listed");
  assert.equal(outOfSyllabus("11th", "States of Matter", "real gases and vander waal’s equation"), true);
  assert.equal(outOfSyllabus("11th", "States of Matter", "Ideal gas equation and Related gas laws"), false);
  assert.equal(outOfSyllabus("11th", "States of Matter"), false, "a partly dropped chapter stays");
  assert.equal(outOfSyllabus("11th", "1 Equilibrium: Chemical Equilibrium", "Le Chatelier"), false);
});

test("every listed entry names a class, chapter and (when given) topics", () => {
  for (const o of m.scope.OUT_OF_SYLLABUS) {
    assert.ok(o.chapter.trim() && ["11th", "12th"].includes(o.standard), JSON.stringify(o));
    if (o.topics) assert.ok(o.topics.length && o.topics.every((t) => t.trim()), JSON.stringify(o));
  }
  assert.equal(new Set(m.scope.OUT_OF_SYLLABUS.map((o) => `${o.standard}|${o.chapter.toLowerCase()}`)).size, m.scope.OUT_OF_SYLLABUS.length, "no chapter listed twice");
});

test("the syllabus leaves dropped chapters and topics out", async () => {
  const chapters = await m.syllabus.syllabusFor("Chemistry");
  assert.deepEqual(
    chapters.map((c) => [c.standard, c.chapter, c.topics, c.questionCount]),
    [
      // In teaching order: Equilibrium is NCERT chapter 6; States of Matter is not in the current book.
      ["11th", "1 Equilibrium: Chemical Equilibrium", ["Le Chatelier"], 1],
      ["11th", "States of Matter", ["Ideal gas equation and Related gas laws"], 2],
      ["12th", "Surface Chemistry", ["Adsorption and Adsorption isotherm"], 1],
    ]
  );
});

test("practice pools leave them out; the bank keeps them", async () => {
  const { Question, pyq } = m;
  const topicsOf = async (filter: Record<string, unknown>) => (await Question.find(filter).lean<{ topic: string }[]>()).map((x) => x.topic).sort();
  assert.deepEqual(await topicsOf(pyq.pyqFilter("JEE", "Chemistry")), ["Adsorption and Adsorption isotherm", "Ideal gas equation and Related gas laws", "Le Chatelier"]);
  assert.deepEqual(await topicsOf(pyq.pyqFilter("JEE", "Chemistry", "Solid State")), []);
  assert.deepEqual(await topicsOf(pyq.otherFilter("Chemistry")), ["Ideal gas equation and Related gas laws"]);
  assert.deepEqual(await topicsOf(pyq.poolFilter("JEE", "Chemistry", "all")), ["Adsorption and Adsorption isotherm", "Ideal gas equation and Related gas laws", "Ideal gas equation and Related gas laws", "Le Chatelier"]);
  assert.equal(await Question.countDocuments({}), 8, "nothing is removed from the bank");
});

test("a dropped topic's learning page gets a status, not data", async () => {
  const { connection } = await m.db.connectDB();
  const id = (chapter: string, topic: string) => JSON.stringify(["unversioned:JEE", "Chemistry", "12", chapter, topic, ""]);
  const student = { program: "JEE" as const, track: "JEE" as const };
  const hidden = await m.learning.learningUnit(connection.db!, student, id("Solid State", "Crystal packing"));
  assert.deepEqual(hidden, { identity: { status: "out-of-syllabus", version: "unversioned:JEE" } });
  const kept = await m.learning.learningUnit(connection.db!, student, id("Surface Chemistry", "Adsorption and Adsorption isotherm"));
  assert.equal(kept.identity.status, "ok");
});
