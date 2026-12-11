// Redis/BullMQ step 1 against a real Redis: the cache, versions, a job going
// from the API through a worker and back, queue counts and worker presence.
// Needs TEST_REDIS_URL (e.g. `docker run --rm -p 6390:6379 redis:7.4-alpine`
// then TEST_REDIS_URL=redis://127.0.0.1:6390); skipped without it. Every key
// is under a prefix made for the run, and removed at the end.
// Run with: TEST_REDIS_URL=redis://127.0.0.1:6390 npm test
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Worker } from "bullmq";
import Redis from "ioredis";

const url = process.env.TEST_REDIS_URL;
const skip = url ? false : "set TEST_REDIS_URL to run against a real Redis";
const prefix = `quest-test-${process.pid}-${Date.now()}`;
let m: Awaited<ReturnType<typeof load>>;
let admin: Redis;

async function load() {
  return {
    cache: await import("@/lib/infra/cache"),
    queues: await import("@/lib/infra/queues"),
    redis: await import("@/lib/infra/redis"),
    presence: await import("@/lib/infra/presence"),
    registry: await import("@/worker/registry"),
  };
}

before(async () => {
  if (!url) return;
  for (const name of Object.keys(process.env)) if (name.startsWith("REDIS_")) delete process.env[name];
  process.env.REDIS_URL = url;
  process.env.REDIS_PREFIX = prefix;
  // The registry loads the mail and push handlers, which need a database URI to load (nothing connects).
  process.env.MONGODB_URI ||= "mongodb://127.0.0.1:1/unused";
  m = await load();
  admin = new Redis(url);
});

after(async () => {
  if (!url) return;
  await m.queues.closeQueues();
  await m.redis.closeRedis();
  const keys = await admin.keys(`${prefix}:*`);
  if (keys.length) await admin.del(...keys);
  await admin.quit();
});

describe("cache on a real Redis", { skip }, () => {
  test("first read loads, the next is a hit, forget() makes it load again", async () => {
    let loads = 0;
    const read = () => m.cache.cached("t:a", 60, async () => ({ n: ++loads, at: new Date(0) }));
    assert.deepEqual(await read(), { n: 1, at: new Date(0) });
    await new Promise((resolve) => setTimeout(resolve, 50)); // the write is not awaited
    assert.deepEqual(await read(), { n: 1, at: new Date(0).toISOString() }, "a hit comes back in its JSON form");
    assert.ok((await admin.ttl(`${prefix}:c:t:a`)) > 0, "entries always expire");
    await m.cache.forget("t:a");
    assert.equal((await read()).n, 2);
  });

  test("concurrent misses share one load", async () => {
    let loads = 0;
    const slow = () => m.cache.cached("t:rush", 60, async () => {
      loads++;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return loads;
    });
    const results = await Promise.all(Array.from({ length: 20 }, slow));
    assert.equal(loads, 1);
    assert.ok(results.every((r) => r === 1));
  });

  test("bumpVersion() retires entries keyed with version()", async () => {
    let loads = 0;
    const read = async () => m.cache.cached(`t:v:${await m.cache.version("bank")}`, 60, async () => ++loads);
    assert.equal(await m.cache.version("bank"), "0");
    await read();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await read();
    assert.equal(loads, 1);
    await m.cache.bumpVersion("bank");
    assert.equal(await m.cache.version("bank"), "1");
    await read();
    assert.equal(loads, 2);
  });
});

describe("queues on a real Redis", { skip }, () => {
  test("a job goes from enqueue() through a worker and back", async () => {
    const worker = new Worker("system", m.registry.processorFor("system"), {
      connection: { url: url!, maxRetriesPerRequest: null },
      prefix: m.queues.queuePrefix(),
    });
    try {
      const added = await m.queues.enqueue("system", "ping", { from: "test", at: 1 });
      assert.equal(added.queued, true);
      if (!added.queued) return;
      const outcome = await m.queues.waitForJob("system", added.id, 5000);
      assert.equal(outcome.state, "completed");
      assert.equal((outcome.result as { from: string }).from, "test");
      const counts = await m.queues.queueCounts();
      assert.equal(typeof counts.system, "object");
    } finally {
      await worker.close();
    }
  });

  test("an unknown job name fails at once, without retries", async () => {
    const worker = new Worker("system", m.registry.processorFor("system"), { connection: { url: url!, maxRetriesPerRequest: null }, prefix: m.queues.queuePrefix() });
    try {
      // Bypass the typed helper on purpose: an old or wrong job name.
      const added = await m.queues.enqueue("system", "nope" as "ping", { from: "test", at: 1 }, { attempts: 3 });
      assert.equal(added.queued, true);
      if (!added.queued) return;
      const outcome = await m.queues.waitForJob("system", added.id, 5000);
      assert.equal(outcome.state, "failed");
      assert.match(outcome.failedReason ?? "", /no job called "nope"/);
    } finally {
      await worker.close();
    }
  });

  test("enqueueOr() queues instead of running inline when Redis is up and a worker runs the queue", async () => {
    let ran = 0;
    // Redis up but no worker: a queued job would only wait, so it runs in the request.
    m.presence.forgetWorkers();
    const alone = await m.queues.enqueueOr("system", "ping", { from: "test", at: 2 }, async () => ++ran);
    assert.equal(alone.queued, false);
    assert.equal(ran, 1);
    const note = { id: "host:2", queues: ["system"], heavyHeld: [], live: null, startedAt: new Date().toISOString(), at: new Date().toISOString() };
    await admin.set(m.presence.presenceKey("host:2"), JSON.stringify(note), "EX", 5);
    m.presence.forgetWorkers();
    const out = await m.queues.enqueueOr("system", "ping", { from: "test", at: 2 }, async () => ++ran);
    assert.equal(out.queued, true);
    assert.equal(ran, 1);
  });

  test("on a brand-new connection, ping and the worker list wait for it instead of failing", async () => {
    await m.queues.closeQueues();
    await m.redis.closeRedis();
    // The first call makes new connections, still opening at this moment.
    const [cache, queue, workers] = await Promise.all([m.redis.pingRedis(m.redis.cacheRedis()), m.redis.pingRedis(m.redis.queueRedis()), m.presence.readPresence(m.redis.queueRedis())]);
    assert.equal(cache.ok, true);
    assert.equal(queue.ok, true);
    assert.ok(Array.isArray(workers));
  });

  test("worker presence notes are listed while they last", async () => {
    const note = { id: "host:1", queues: ["system"], heavyHeld: [], live: null, startedAt: new Date().toISOString(), at: new Date().toISOString() };
    await admin.set(m.presence.presenceKey("host:1"), JSON.stringify(note), "EX", 5);
    const seen = await m.presence.readPresence(m.redis.queueRedis());
    assert.ok(Array.isArray(seen) && seen.some((w) => w.id === "host:1"));
  });
});
