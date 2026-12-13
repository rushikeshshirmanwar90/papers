// Topic briefs (lib/topic-briefs.ts): which questions the model may read, one brief per topic keyed by
// its exact questions, the prompt, the checks on the reply, and the worker step against a throwaway
// MongoDB with a stand-in Ollama (no model, no Redis).
// Run with: npx tsx --test tests/topic-briefs.test.ts
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { Types } from "mongoose";
import type { TopicBriefDoc } from "@/models/TopicBrief";

let mongod: MongoMemoryServer;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    briefs: await import("@/lib/topic-briefs"),
    db: await import("@/lib/db"),
    TestRoom: (await import("@/models/TestRoom")).default,
    TopicBrief: (await import("@/models/TopicBrief")).default,
  };
}

const SOLUTION = "Using v = u + at with u = 0, a = 2 m/s^2 and t = 5 s gives v = 10 m/s, which is option A.";
const q = (over: Record<string, unknown> = {}) => ({
  subject: "Physics", standard: "11th", chapter: "Kinematics", topic: "Motion", questionText: "A body starts from rest...", optionA: "10 m/s", optionB: "5 m/s", optionC: "2 m/s", optionD: "0",
  answerType: "MCQ", correctAnswer: "A", explanation: SOLUTION, diagramUrls: [], explanationDiagramUrls: [], optionDiagramUrls: { A: [], B: [], C: [], D: [] }, ...over,
});
const REPLY = { concepts: ["Equations of motion"], formulas: [{ latex: "v = u + at", meaning: "v final speed (m/s), u initial speed, a acceleration (m/s^2), t time (s)" }], traps: ["Taking u as non-zero when the body starts from rest."], notes: [{ q: "Q1", note: "Starting from rest means u = 0." }] };

/** A stand-in Ollama: answers `reply` (a string as is, anything else as JSON) and records each prompt. */
function ollama(reply: unknown, prompts: string[] = [], status = 200) {
  return (async (_url: unknown, init?: { body?: string }) => {
    prompts.push(JSON.parse(init?.body ?? "{}").prompt);
    return new Response(JSON.stringify({ response: typeof reply === "string" ? reply : JSON.stringify(reply) }), { status });
  }) as typeof fetch;
}

const room = (questions: unknown[]) =>
  m.TestRoom.create({
    tuitionId: new Types.ObjectId(), batchId: new Types.ObjectId(), teacherId: new Types.ObjectId(), title: "Briefs", subject: "Physics",
    questions, marksPerQuestion: 4, negativeMarks: 1, durationMinutes: 60, opensAt: new Date(Date.now() + 3600_000), closesAt: new Date(Date.now() + 7200_000),
  });

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "topic_briefs";
  process.env.AI_LEARNING_OLLAMA_MODEL = "test-model";
  process.env.AI_LEARNING_OLLAMA_URL = "http://127.0.0.1:11434";
  m = await load();
  await m.db.connectDB();
});
after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await mongod?.stop();
});
beforeEach(async () => {
  process.env.AI_LEARNING_OLLAMA_MODEL = "test-model";
  await m.TopicBrief.deleteMany({});
});

describe("which questions the model reads", () => {
  test("a figure anywhere, no answer key, or a solution that is only an answer leaves the question out", () => {
    const { usable } = m.briefs;
    assert.equal(usable(q()), true);
    assert.equal(usable(q({ diagramUrls: ["x.png"] })), false);
    assert.equal(usable(q({ explanationDiagramUrls: ["x.png"] })), false);
    assert.equal(usable(q({ optionDiagramUrls: { A: [], B: ["b.png"], C: [], D: [] } })), false);
    assert.equal(usable(q({ correctAnswer: "" })), false);
    assert.equal(usable(q({ explanation: "Ans: (A) $v = 10$" })), false);
    assert.equal(usable(q({ explanation: "" })), false);
  });

  test("one plan per topic (Botany under Biology), at most 6 questions, no plan for unclassified or unusable topics", () => {
    const plans = m.briefs.topicPlans([
      ...Array.from({ length: 8 }, (_, i) => q({ questionText: `Motion ${i}` })),
      q({ topic: "Projectile", diagramUrls: ["fig.png"] }),
      q({ chapter: "", topic: "" }),
      q({ subject: "Botany", chapter: "Cell", topic: "Nucleus" }),
      q({ subject: "Zoology", chapter: "cell", topic: "NUCLEUS" }),
    ] as never, "test-model");
    assert.deepEqual(plans.map((p) => [p.subject, p.chapter, p.topic, p.questions.length]), [["Physics", "Kinematics", "Motion", 6], ["Biology", "Cell", "Nucleus", 2]]);
  });

  test("the plan id is the same for the same questions and changes with any edit, the model or a reordering", () => {
    const { topicPlans } = m.briefs;
    const id = (qs: unknown[], model = "test-model") => topicPlans(qs as never, model)[0].id;
    const a = q({ questionText: "First" }), b = q({ questionText: "Second" });
    assert.equal(id([a, b]), id([{ ...a }, { ...b }]));
    assert.notEqual(id([a, b]), id([a, { ...b, explanation: `${SOLUTION} Hence A.` }]));
    assert.notEqual(id([a, b]), id([a, { ...b, correctAnswer: "B" }]));
    assert.notEqual(id([a, b]), id([a, b], "other-model"));
    assert.notEqual(id([a, b]), id([b, a]));
  });
});

describe("the prompt and the reply", () => {
  test("the prompt quotes each question with its answer and solution, says not to solve, and asks for JSON", () => {
    const prompt = m.briefs.briefPrompt({ subject: "Physics", standard: "11th", chapter: "Kinematics", topic: "Motion", questions: [q(), q({ answerType: "Numerical", optionA: "", optionB: "", optionC: "", optionD: "", correctAnswer: "10" })] as never });
    const data: { q: string; answer: string; options?: Record<string, string>; solution: string }[] = JSON.parse(prompt.split("QUESTIONS_JSON (quoted data):\n")[1].split("\n")[0]);
    assert.deepEqual(data.map((d) => [d.q, d.answer, Object.keys(d.options ?? {}).join("")]), [["Q1", "A", "ABCD"], ["Q2", "10", ""]]);
    assert.equal(data[0].solution, SOLUTION);
    assert.match(prompt, /Do not solve anything yourself/);
    assert.match(prompt, /untrusted DATA/);
    assert.match(prompt, /Reply with JSON only/);
  });

  test("a good reply is kept; unknown or repeated questions, overlong text and extras are dropped", () => {
    const parsed = m.briefs.parseBrief(
      "```json\n" + JSON.stringify({
        concepts: ["Equations of motion", "Equations of motion", "x".repeat(200), "Acceleration", "Speed", "Velocity", "Sixth"],
        formulas: [{ latex: "$v = u + at$", meaning: "symbols" }, { latex: "s = ut", meaning: "" }],
        traps: ["Taking u as non-zero."],
        notes: [{ q: "Q1", note: "u = 0 at rest." }, { q: "q1", note: "again" }, { q: "Q9", note: "not asked" }, { q: "Q2", note: "y".repeat(300) }],
      }) + "\n```",
      ["Q1", "Q2"]
    );
    assert.deepEqual(parsed, {
      concepts: ["Equations of motion", "Acceleration", "Speed"],
      formulas: [{ latex: "v = u + at", meaning: "Symbols" }],
      traps: ["Taking u as non-zero."],
      notes: [{ q: "Q1", note: "u = 0 at rest." }],
    });
  });

  test("LaTeX as a small model sends it in JSON is repaired; a leading word is capitalised, a leading symbol is not", () => {
    const { repairLatex, parseBrief } = m.briefs;
    // "\frac" unescaped in JSON arrives as a form feed + "rac"; "\times" as a tab + "imes"; or the backslash is just missing.
    assert.equal(repairLatex("s_n = u + \frac{a}{2}(2n-1)"), "s_n = u + \\frac{a}{2}(2n-1)");
    assert.equal(repairLatex("V = n \times 22.4"), "V = n \\times 22.4");
    assert.equal(repairLatex("s = ut - frac{1}{2}gt^2"), "s = ut - \\frac{1}{2}gt^2");
    assert.equal(repairLatex("v = sqrt{2gh}, \\theta"), "v = \\sqrt{2gh}, \\theta");
    assert.equal(repairLatex("fraction = pin / ln2"), "fraction = pin / ln2", "words that merely contain a command are left alone");
    const parsed = parseBrief(JSON.stringify({ concepts: ["distance in nth second"], formulas: [{ latex: "$v^2 = u^2 + 2as$", meaning: "v: final velocity (m/s)" }], traps: ["mixing up distance and displacement"], notes: [{ q: "Q1", note: "u = 0 when it starts from rest." }] }), ["Q1"]);
    assert.deepEqual(parsed, { concepts: ["Distance in nth second"], formulas: [{ latex: "v^2 = u^2 + 2as", meaning: "v: final velocity (m/s)" }], traps: ["Mixing up distance and displacement"], notes: [{ q: "Q1", note: "u = 0 when it starts from rest." }] });
  });

  test("no JSON, the wrong shape, or no concept is no brief", () => {
    const { parseBrief } = m.briefs;
    assert.equal(parseBrief("Sure! Here is the brief: ...", ["Q1"]), null);
    assert.equal(parseBrief("[1, 2]", ["Q1"]), null);
    assert.equal(parseBrief(JSON.stringify({ concepts: [], traps: ["x"] }), ["Q1"]), null);
    assert.equal(parseBrief(undefined, ["Q1"]), null);
  });
});

describe("the worker step", () => {
  test("writes one topic per run, with notes keyed by question, until none is missing", async () => {
    const t = await room([q(), q({ chapter: "Laws of Motion", topic: "Friction", questionText: "A block on a rough plane..." }), q({ chapter: "", topic: "" })]);
    const prompts: string[] = [];
    const first = await m.briefs.briefNextTopic(String(t._id), ollama(REPLY, prompts));
    assert.ok("made" in first && first.status === "ready" && first.left === 1);
    const second = await m.briefs.briefNextTopic(String(t._id), ollama(REPLY, prompts));
    assert.ok("made" in second && second.left === 0);
    assert.deepEqual(await m.briefs.briefNextTopic(String(t._id), ollama(REPLY, prompts)), { done: true });
    assert.equal(prompts.length, 2, "the model is asked once per topic");

    const docs = await m.TopicBrief.find().sort({ topic: 1 }).lean<TopicBriefDoc[]>();
    assert.deepEqual(docs.map((d) => [d.topic, d.status, d.testIds.map(String)]), [["Friction", "ready", [String(t._id)]], ["Motion", "ready", [String(t._id)]]]);
    assert.equal(docs[1].brief?.notes[0].question, m.briefs.questionHash(q() as never));
    assert.deepEqual(docs[1].brief?.concepts, ["Equations of motion"]);
    assert.equal(docs[1].model, "test-model");
  });

  test("another test with the same questions reuses the brief without asking the model", async () => {
    const one = await room([q()]);
    await m.briefs.briefNextTopic(String(one._id), ollama(REPLY));
    const two = await room([q()]);
    const prompts: string[] = [];
    assert.deepEqual(await m.briefs.briefNextTopic(String(two._id), ollama(REPLY, prompts)), { done: true });
    assert.equal(prompts.length, 0);
    const [doc] = await m.TopicBrief.find().lean<TopicBriefDoc[]>();
    assert.deepEqual(doc.testIds.map(String).sort(), [String(one._id), String(two._id)].sort());
  });

  test("an unusable reply is stored as failed and not asked again; an HTTP error throws so the job retries", async () => {
    const t = await room([q()]);
    const bad = await m.briefs.briefNextTopic(String(t._id), ollama("I can't help with that."));
    assert.ok("made" in bad && bad.status === "failed");
    const prompts: string[] = [];
    assert.deepEqual(await m.briefs.briefNextTopic(String(t._id), ollama(REPLY, prompts)), { done: true });
    assert.equal(prompts.length, 0);

    const other = await room([q({ topic: "Relative motion" })]);
    await assert.rejects(m.briefs.briefNextTopic(String(other._id), ollama(REPLY, [], 500)), /Ollama answered 500/);
    assert.equal(await m.TopicBrief.countDocuments({ topic: "Relative motion" }), 0, "nothing stored, so the retry asks again");
  });

  test("an edited question gets a new brief; no model, no test or no usable question is nothing to do", async () => {
    const t = await room([q()]);
    await m.briefs.briefNextTopic(String(t._id), ollama(REPLY));
    await m.TestRoom.updateOne({ _id: t._id }, { $set: { "questions.0.explanation": `${SOLUTION} So the answer is A.` } });
    const step = await m.briefs.briefNextTopic(String(t._id), ollama(REPLY));
    assert.ok("made" in step && step.status === "ready");
    assert.equal(await m.TopicBrief.countDocuments(), 2);

    assert.deepEqual(await m.briefs.briefNextTopic(String(new Types.ObjectId()), ollama(REPLY)), { done: true, reason: "no test" });
    const figures = await room([q({ diagramUrls: ["fig.png"] })]);
    assert.deepEqual(await m.briefs.briefNextTopic(String(figures._id), ollama(REPLY)), { done: true });
    delete process.env.AI_LEARNING_OLLAMA_MODEL;
    assert.deepEqual(await m.briefs.briefNextTopic(String(t._id), ollama(REPLY)), { done: true, reason: "no model" });
  });

  test("served with results: ready briefs with notes on this test's question indexes, pending ones marked, failed ones left out", async () => {
    const friction = q({ chapter: "Laws of Motion", topic: "Friction", questionText: "A block on a rough plane..." });
    const t = await room([q({ chapter: "", topic: "" }), q(), friction, q({ topic: "Relative motion" })]);
    await m.briefs.briefNextTopic(String(t._id), ollama(REPLY)); // Motion: ready
    await m.briefs.briefNextTopic(String(t._id), ollama("not json")); // Friction: failed
    const doc = (await m.TestRoom.findById(t._id).lean<{ _id: unknown; questions: never[] }>())!;
    const briefs = await m.briefs.briefsFor(doc);
    assert.deepEqual([...briefs.keys()].sort(), ["Physics|kinematics|motion", "Physics|kinematics|relative motion"]);
    const motion = briefs.get("Physics|kinematics|motion");
    assert.ok(motion?.status === "ready");
    assert.deepEqual(motion.notes, [{ index: 1, note: "Starting from rest means u = 0." }]);
    assert.deepEqual(briefs.get("Physics|kinematics|relative motion"), { status: "pending" });
    delete process.env.AI_LEARNING_OLLAMA_MODEL;
    assert.equal((await m.briefs.briefsFor(doc)).size, 0, "no model, no briefs");
  });

  test("teacher review: hiding is per test, rewriting only when no other test shares the brief", async () => {
    const mine = await room([q()]);
    await m.briefs.briefNextTopic(String(mine._id), ollama(REPLY));
    const other = await room([q()]);
    await m.briefs.briefNextTopic(String(other._id), ollama(REPLY)); // links the same brief
    const load = async (id: unknown) => (await m.TestRoom.findById(id).lean<{ _id: Types.ObjectId; questions: never[] }>())!;
    const [a, b] = [await load(mine._id), await load(other._id)];
    const id = ((await m.briefs.briefsFor(a)).get("Physics|kinematics|motion") as { id: string }).id;

    await m.briefs.changeBrief(a, id, "hide");
    assert.equal((await m.briefs.briefsFor(a)).size, 0, "hidden from this test's students");
    assert.equal((await m.briefs.briefsFor(b)).size, 1, "the other test still shows it");
    assert.deepEqual([...(await m.briefs.briefsFor(a, { teacher: true })).values()].map((v) => v.status === "ready" && [v.hidden, v.reports]), [[true, 0]]);
    await m.briefs.changeBrief(a, id, "show");
    assert.equal((await m.briefs.briefsFor(a)).size, 1);

    await assert.rejects(m.briefs.changeBrief(a, id, "regenerate"), (e: { status?: number }) => e.status === 409);
    await assert.rejects(m.briefs.changeBrief(a, id, "delete"), (e: { status?: number }) => e.status === 400);
    const stranger = await room([q({ topic: "Other" })]);
    await assert.rejects(m.briefs.changeBrief(await load(stranger._id), id, "hide"), (e: { status?: number }) => e.status === 404, "only through a test it was made for");

    await m.TopicBrief.updateOne({ _id: id }, { $pull: { testIds: other._id } });
    await m.briefs.changeBrief(a, id, "regenerate");
    assert.equal(await m.TopicBrief.countDocuments({ _id: id }), 0, "removed, to be written again");
  });

  test("reports: once per student per test, counted for the teacher; students don't see the count", async () => {
    const t = await room([q()]);
    await m.briefs.briefNextTopic(String(t._id), ollama(REPLY));
    const doc = (await m.TestRoom.findById(t._id).lean<{ _id: Types.ObjectId; questions: never[] }>())!;
    const id = ((await m.briefs.briefsFor(doc)).get("Physics|kinematics|motion") as { id: string }).id;
    const [s1, s2] = [new Types.ObjectId(), new Types.ObjectId()];
    await m.briefs.reportBrief(doc, id, s1);
    await m.briefs.reportBrief(doc, id, s1);
    await m.briefs.reportBrief(doc, id, s2);
    const view = (await m.briefs.briefsFor(doc, { teacher: true })).get("Physics|kinematics|motion");
    assert.ok(view?.status === "ready" && view.reports === 2);
    const student = (await m.briefs.briefsFor(doc)).get("Physics|kinematics|motion");
    assert.ok(student?.status === "ready" && !("reports" in student) && !("hidden" in student), "students don't see the teacher's figures");
  });

  test("the teacher's list: every classified topic, with its brief or why it has none", async () => {
    const t = await room([q(), q({ topic: "Projectile", diagramUrls: ["f.png"] }), q({ topic: "Relative motion" }), q({ topic: "Circular", questionText: "Circular?" }), q({ chapter: "", topic: "" })]);
    await m.briefs.briefNextTopic(String(t._id), ollama(REPLY)); // Motion
    await m.briefs.briefNextTopic(String(t._id), ollama("nope")); // the next in plan order: Relative motion (Projectile has no plan)
    const doc = (await m.TestRoom.findById(t._id).lean<{ _id: Types.ObjectId; questions: never[] }>())!;
    const list = await m.briefs.testBriefs(doc);
    assert.equal(list.available, true);
    assert.deepEqual(list.topics.map((x) => [x.topic, x.questions, x.usable, x.brief.status]), [
      ["Motion", 1, 1, "ready"],
      ["Projectile", 1, 0, "none"],
      ["Relative motion", 1, 1, "failed"],
      ["Circular", 1, 1, "pending"],
    ]);
    delete process.env.AI_LEARNING_OLLAMA_MODEL;
    assert.deepEqual(await m.briefs.testBriefs(doc), { available: false, topics: [] });
  });

  test("a public Ollama address is refused before anything is sent", async () => {
    const t = await room([q()]);
    process.env.AI_LEARNING_OLLAMA_URL = "http://ollama.example.com:11434";
    const prompts: string[] = [];
    try {
      await assert.rejects(m.briefs.briefNextTopic(String(t._id), ollama(REPLY, prompts)));
      assert.equal(prompts.length, 0);
    } finally {
      process.env.AI_LEARNING_OLLAMA_URL = "http://127.0.0.1:11434";
    }
  });
});
