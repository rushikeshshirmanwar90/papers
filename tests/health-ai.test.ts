// GET /api/health?detail=1 says whether the AI model is on: configured, which model, and whether Ollama
// answers (/api/version, 2 seconds at most). The address is never printed.
// Run with: npm test
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { NextRequest } from "next/server";

const KEY = "health-test-admin-key-0123456789abcdef";
const SECRET_HOST = "10.9.8.7";
let mongod: MongoMemoryServer;
const realFetch = globalThis.fetch;
let seen: string[] = [];
let behave: (signal?: AbortSignal | null) => Promise<Response> = async () => new Response(JSON.stringify({ version: "0.9.0" }), { status: 200 });

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "health_ai";
  process.env.JWT_SECRET = "health-test-jwt-secret-0123456789abcdef";
  process.env.ADMIN_API_KEY = KEY;
  for (const n of Object.keys(process.env)) if (n.startsWith("REDIS_") || n === "QUEUES_DISABLED") delete process.env[n];
  await (await import("@/lib/db")).connectDB();
  globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
    if (!String(input).includes(SECRET_HOST) && !String(input).includes("ollama")) return realFetch(input, init);
    seen.push(String(input));
    return behave(init?.signal);
  }) as typeof fetch;
});
after(async () => {
  globalThis.fetch = realFetch;
  await (await import("mongoose")).default.disconnect();
  await mongod.stop();
});

async function detail() {
  const { GET } = await import("@/app/api/health/route");
  const res = await GET(new NextRequest("http://localhost:3000/api/health?detail=1", { headers: { "x-admin-key": KEY } }));
  assert.equal(res.status, 200);
  const text = await res.text();
  return { body: JSON.parse(text), text };
}

describe("health says whether the AI is on", () => {
  test("no model set: not configured, Ollama isn't asked", async () => {
    delete process.env.AI_LEARNING_OLLAMA_MODEL;
    process.env.AI_LEARNING_OLLAMA_URL = `http://${SECRET_HOST}:11434`;
    seen = [];
    assert.deepEqual((await detail()).body.ai, { configured: false, model: null, reachable: false });
    assert.equal(seen.length, 0);
  });

  test("a model and a reachable Ollama: reachable, asked at /api/version, address not printed", async () => {
    process.env.AI_LEARNING_OLLAMA_MODEL = "qwen-test";
    seen = [];
    const { body, text } = await detail();
    assert.deepEqual(body.ai, { configured: true, model: "qwen-test", reachable: true });
    assert.match(seen[0], /\/api\/version$/);
    assert.doesNotMatch(text, new RegExp(SECRET_HOST));
  });

  test("an Ollama that is down, refuses, or answers an error is not reachable", async () => {
    for (const make of [async () => { throw new Error("connect ECONNREFUSED"); }, async () => new Response("no", { status: 502 })]) {
      behave = make;
      assert.equal((await detail()).body.ai.reachable, false);
    }
  });

  test("a hanging Ollama is given up on after about 2 seconds", async () => {
    // Like a real fetch, it gives up when told to.
    behave = (signal) => new Promise<Response>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const started = Date.now();
    assert.equal((await detail()).body.ai.reachable, false);
    assert.ok(Date.now() - started < 4000);
  });

  test("an address that is not private is never called", async () => {
    behave = async () => new Response("{}", { status: 200 });
    process.env.AI_LEARNING_OLLAMA_URL = "http://ollama.example.com:11434";
    seen = [];
    assert.equal((await detail()).body.ai.reachable, false);
    assert.equal(seen.length, 0);
  });
});
