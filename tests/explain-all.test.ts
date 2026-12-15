// Explaining every topic ahead of time (lib/ai-learning/explain-all.ts, src/worker/explain-all.ts):
// the topic list matches the app's, what it stores is what the app then finds at once (for any level),
// a second run makes nothing, and a model that is down is waited for while a broken topic is skipped.
// Runs against a throwaway in-memory MongoDB; the Ollama model is a fake fetch.
// Run with: npm test
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server";

let mongod: MongoMemoryReplSet;
let m: Awaited<ReturnType<typeof load>>;
const realFetch = globalThis.fetch;
let generateCalls = 0;

async function load() {
  return {
    all: await import("@/lib/ai-learning/explain-all"),
    explain: await import("@/lib/ai-learning/explain"),
    cell: await import("@/lib/ai-learning/explain-cell"),
    handler: await import("@/lib/ai-learning/handler"),
    resolve: await import("@/lib/syllabus-mapping/resolve"),
    http: await import("@/lib/http"),
    db: await import("@/lib/db"),
    mongoose: (await import("mongoose")).default,
  };
}

const question = (subject: string, standard: string, chapter: string, topic: string) => ({
  subject, standard, chapter, topic, examCategory: "JEE/NEET", questionText: `About ${topic || chapter}`, correctAnswer: "A",
});

before(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1, configSettings: { electionTimeoutMillis: 3000 } } });
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "explain_all";
  process.env.JWT_SECRET = "explain-all-test-jwt-secret-0123456789abcdef";
  process.env.AI_LEARNING_OLLAMA_MODEL = "fake-model";
  process.env.AI_LEARNING_OLLAMA_URL = "http://127.0.0.1:11434";
  delete process.env.REDIS_URL;
  delete process.env.REDIS_QUEUE_URL;
  delete process.env.REDIS_CACHE_URL;
  globalThis.fetch = (async (url: unknown) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/tags") return Response.json({ models: [{ name: "fake-model" }] });
    if (path === "/api/generate") {
      generateCalls++;
      return Response.json({ response: "## The idea\nA **unit** is a fixed amount used to measure.\n## Remember\n- Always write the unit.", done_reason: "stop" });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  m = await load();
  await m.db.connectDB();
  await m.mongoose.connection.db!.collection("questions").insertMany([
    question("Physics", "11th", "Units and Measurements", "Units"),
    question("Physics", "11th", "Units and Measurements", "Units"),
    question("Physics", "11th", "Laws of Motion", ""),
    question("Mathematics", "11th", "Sets", "Sets"),
    question("Botany", "11th", "Cell: The Unit of Life", "Cell Organelles"),
    question("Botany", "12th", "Reproduction in Organisms", "Asexual Reproduction"), // dropped from the NEET syllabus: never listed
  ]);
});

after(async () => {
  globalThis.fetch = realFetch;
  await m?.mongoose.disconnect();
  await mongod?.stop();
});

describe("explain every topic", () => {
  const quiet = { respectLiveTests: false, wait: async () => {}, log: () => {} };

  test("lists every topic of both programs, as the app names them", async () => {
    const topics = await m.all.allTopics();
    const names = topics.map((t) => `${t.program} ${t.subject} ${t.chapter} | ${t.topic}`).sort();
    assert.deepEqual(names, [
      "JEE Mathematics Sets | Sets",
      "JEE Physics Laws of Motion | ",
      "JEE Physics Units and Measurements | Units",
      "NEET Biology Cell: The Unit of Life | Cell Organelles",
      "NEET Physics Laws of Motion | ",
      "NEET Physics Units and Measurements | Units",
    ]);
    // The app's node id (learning-node.ts): a Botany question is under Biology, class "11".
    const bio = topics.find((t) => t.subject === "Biology")!;
    assert.equal(bio.cell, JSON.stringify(["unversioned:NEET", "Biology", "11", "Cell: The Unit of Life", "Cell Organelles", ""]));
    assert.deepEqual((await m.all.allTopics({ program: "JEE", subject: "Physics" })).length, 2);
  });

  test("explains each topic once, and the app then finds it at once for any level", async () => {
    const db = m.mongoose.connection.db!;
    const topics = await m.all.allTopics();
    generateCalls = 0;
    const first = await m.all.explainAll(db, topics, { modes: ["simpler"], ...quiet });
    // Physics topics are the same for JEE and NEET: made once, found stored the second time.
    assert.equal(first.made + first.alreadyStored, topics.length);
    assert.equal(first.made, generateCalls);
    assert.equal(first.remaining, 0);
    assert.equal(first.skipped, 0);

    // What a student's Explain asks for (handler.ts): their own level, exam and the syllabus area.
    const sets = topics.find((t) => t.subject === "Mathematics")!;
    const parsed = m.resolve.readNodeId(sets.cell);
    assert.equal(parsed.status, "ok");
    if (parsed.status !== "ok") return;
    const area = m.handler.syllabusArea(sets.cell, parsed.node, { examVersion: "unversioned:JEE" })!;
    for (const level of ["Foundation", "Advanced"]) {
      const asked = { ...area, exam: "JEE", understanding: { name: level } };
      const context = await m.cell.contextFor(db, parsed.node, asked);
      const found = await m.explain.explain("me:student", asked, "simpler", context, fetch, db, "live", { storeOnly: true });
      assert.ok(found?.text.includes("unit"), `stored explanation served for ${level}`);
    }

    generateCalls = 0;
    const again = await m.all.explainAll(db, topics, { modes: ["simpler"], ...quiet });
    assert.equal(again.made, 0);
    assert.equal(again.alreadyStored, topics.length);
    assert.equal(generateCalls, 0, "nothing is generated twice");

    const counts = await m.all.status(db, topics, ["simpler", "example"], () => {});
    assert.deepEqual(counts.simpler, { stored: topics.length, missing: 0 });
    assert.deepEqual(counts.example, { stored: 0, missing: topics.length });
  });

  test("waits for a model that is down, skips a topic that can never be explained, gives up on one that always fails", async () => {
    const { HttpError } = m.http;
    const topics = (["a", "b", "c"] as const).map((k) => ({ cell: k, program: "JEE" as const, subject: "Physics" as const, standard: "11th", chapter: k, topic: k, questions: 1 }));
    let downFor = 2, waited = 0;
    const tries: Record<string, number> = {};
    const explainFn = (async (_db: unknown, cell: string, _level: unknown, _mode: unknown, opts?: { storeOnly?: boolean }) => {
      if (opts?.storeOnly) return null;
      tries[cell] = (tries[cell] ?? 0) + 1;
      if (cell === "a" && downFor-- > 0) throw new HttpError(503, "down");
      if (cell === "b") throw new HttpError(404, "Choose a topic from your syllabus.");
      if (cell === "c") throw new Error("empty reply");
      return { grounded: false };
    }) as never;
    const summary = await m.all.explainAll(m.mongoose.connection.db!, topics, {
      modes: ["simpler"], explainFn, reachable: async () => downFor <= 0 ? true : false, ...quiet,
      wait: async () => void waited++, tries: 2, passes: 3,
    });
    assert.equal(tries.a, 3, "two waits for the model, then made");
    assert.equal(tries.b, 1, "a refused topic is not tried again");
    assert.equal(tries.c, 6, "2 tries × 3 passes, then left");
    assert.deepEqual({ made: summary.made, skipped: summary.skipped, remaining: summary.remaining }, { made: 1, skipped: 1, remaining: 1 });
    assert.ok(waited > 0);
  });

  test("onFailure and readModes", () => {
    const { HttpError } = m.http;
    assert.equal(m.all.onFailure(new HttpError(422, "x"), true), "skip");
    assert.equal(m.all.onFailure(new HttpError(503, "x"), false), "wait-for-model");
    assert.equal(m.all.onFailure(new HttpError(503, "x"), true), "retry");
    assert.equal(m.all.onFailure(new Error("x"), false), "retry");
    assert.deepEqual(m.all.readModes(undefined), ["simpler", "example", "detailed"]);
    assert.deepEqual(m.all.readModes("example, simpler,example"), ["example", "simpler"]);
    assert.throws(() => m.all.readModes("simple"), /Unknown mode/);
  });
});
