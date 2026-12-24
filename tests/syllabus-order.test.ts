// The syllabus lists chapters and topics in teaching (NCERT) order, not A→Z
// (src/lib/syllabus-order.ts): syllabusFor and /api/filters. In-memory MongoDB.
// Run with: npm test
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { NextRequest } from "next/server";

let mongod: MongoMemoryServer;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  const [order, syllabus, filters, db] = await Promise.all([
    import("@/lib/syllabus-order"),
    import("@/lib/syllabus"),
    import("@/app/api/filters/route"),
    import("@/lib/db"),
  ]);
  return { order, syllabus, filters, db, Question: (await import("@/models/Question")).default };
}

// Electrochemistry in NCERT order: cells 2.1, potential 2.2, Nernst 2.3, conductance 2.4, electrolysis 2.5, corrosion 2.8.
const ELECTROCHEMISTRY = [
  "Electrochemical cells",
  "Electrode potential and ECell",
  "Nernst equation and ECS",
  "Conductor and Conductance and Cell constant",
  "Electrolytes and Electrolysis",
  "Faraday’s law of electrolysis",
  "Corrosion",
];

before(async () => {
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "syllabus_order_test";
  m = await load();
  await m.db.connectDB();
  const paperId = new (await import("mongoose")).Types.ObjectId();
  let n = 0;
  const q = (chapter: string, topic: string) => ({
    paperId, questionNumber: ++n, subject: "Chemistry", examCategory: "JEE/NEET", standard: "12th", chapter, topic,
    questionText: `Question ${n}`, optionA: "1", optionB: "2", optionC: "3", optionD: "4", correctAnswer: "A", answerType: "MCQ",
  });
  // Inserted A→Z, plus a topic the order file doesn't know and the chapter's Mix Examples.
  const topics = [...ELECTROCHEMISTRY].sort();
  await m.Question.insertMany([
    q("Electrochemistry", "Mix Examples-Electrochemistry"),
    ...topics.map((t) => q("Electrochemistry", t)),
    q("Electrochemistry", "A topic added later"),
    q("Solutions", "Raoult's law"),
    q("Chemical Kinetics", "Rate of a chemical reaction"),
  ]);
});

after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await mongod?.stop();
});

test("chapters follow the NCERT book, topics the NCERT sections", () => {
  const chapters = ["Chemical Kinetics", "Electrochemistry", "Solutions"].sort(m.order.compareChapters("12th", "Chemistry"));
  assert.deepEqual(chapters, ["Solutions", "Electrochemistry", "Chemical Kinetics"]);
  const topics = [...ELECTROCHEMISTRY].sort().sort(m.order.compareTopics("12th", "Chemistry", "Electrochemistry"));
  assert.deepEqual(topics, ELECTROCHEMISTRY);
  assert.equal(m.order.ncertSection("12th", "Chemistry", "Electrochemistry", "nernst  equation and ecs"), "2.3", "names match in any case and spacing");
});

test("unknown names come after the known ones, A→Z; Mix Examples last", () => {
  const compare = m.order.compareTopics("12th", "Chemistry", "Electrochemistry");
  assert.deepEqual(["Mix Examples-Electrochemistry", "Zeta", "Corrosion", "Alpha"].sort(compare), ["Corrosion", "Alpha", "Zeta", "Mix Examples-Electrochemistry"]);
  assert.deepEqual(["Zeta chapter", "Solutions", "Alpha chapter"].sort(m.order.compareChapters("12th", "Chemistry")), ["Solutions", "Alpha chapter", "Zeta chapter"]);
});

test("compareInSyllabus: class, then chapter, then topic; AI learning's 11/12 and Botany/Zoology work", () => {
  const { compareInSyllabus } = m.order;
  const places = [
    { standard: "12", subject: "Chemistry", chapter: "Electrochemistry", topic: "Corrosion" },
    { standard: "12", subject: "Chemistry", chapter: "Solutions", topic: "Colligative properties" },
    { standard: "11", subject: "Zoology", chapter: "Animal Kingdom", topic: "Phylum-Chordata" },
    { standard: "11th", subject: "Biology", chapter: "Animal Kingdom", topic: "Phylum-Porifera" },
    { standard: "12", subject: "Chemistry", chapter: "Electrochemistry", topic: "Electrochemical cells" },
  ];
  assert.deepEqual([...places].sort(compareInSyllabus).map((p) => p.topic), [
    "Phylum-Porifera",
    "Phylum-Chordata",
    "Colligative properties",
    "Electrochemical cells",
    "Corrosion",
  ]);
  assert.equal(compareInSyllabus({ standard: "11", subject: "Physics", chapter: "Units and Measurements" }, { standard: "11th", subject: "Physics", chapter: "Units and Measurements" }), 0);
});

test("syllabusFor lists the chapters and topics in teaching order", async () => {
  const chapters = await m.syllabus.syllabusFor("Chemistry", ["12th"]);
  assert.deepEqual(chapters.map((c) => c.chapter), ["Solutions", "Electrochemistry", "Chemical Kinetics"]);
  assert.deepEqual(chapters[1].topics, [...ELECTROCHEMISTRY, "A topic added later", "Mix Examples-Electrochemistry"]);
});

test("/api/filters lists chapters, topics and each chapter's topics in teaching order", async () => {
  const res = await m.filters.GET(new NextRequest("http://test/api/filters?examCategory=JEE%2FNEET&standard=12th&subject=Chemistry"));
  const body = await res.json();
  assert.deepEqual(body.chapters, ["Solutions", "Electrochemistry", "Chemical Kinetics"]);
  assert.deepEqual(body.chapterTopics.Electrochemistry, [...ELECTROCHEMISTRY, "A topic added later", "Mix Examples-Electrochemistry"]);
  assert.deepEqual(body.topics, ["Raoult's law", ...ELECTROCHEMISTRY, "A topic added later", "Mix Examples-Electrochemistry", "Rate of a chemical reaction"]);
});
