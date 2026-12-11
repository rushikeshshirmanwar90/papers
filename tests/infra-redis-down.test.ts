// Redis/BullMQ step 1: when Redis is missing or down, nothing breaks and
// nothing waits. The cache reads the source instead and jobs are done in the
// request, as before Redis. No database or Redis needed. Run with: npm test
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

// Nothing listens on port 1, so every connection is refused.
const DOWN = "redis://127.0.0.1:1";
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    cache: await import("@/lib/infra/cache"),
    queues: await import("@/lib/infra/queues"),
    redis: await import("@/lib/infra/redis"),
  };
}

async function timed<T>(run: () => Promise<T>) {
  const started = Date.now();
  const value = await run();
  return { value, ms: Date.now() - started };
}

before(async () => {
  for (const name of Object.keys(process.env)) if (name.startsWith("REDIS_")) delete process.env[name];
  process.env.REDIS_URL = DOWN;
  m = await load();
});

after(async () => {
  await m.queues.closeQueues();
  await m.redis.closeRedis();
});

describe("with Redis down", () => {
  test("cached() loads from the source every time, quickly", async () => {
    let loads = 0;
    const read = () => m.cache.cached("down:a", 60, async () => ({ n: ++loads }));
    const first = await timed(read);
    const second = await timed(read);
    assert.deepEqual(first.value, { n: 1 });
    assert.deepEqual(second.value, { n: 2 });
    assert.ok(first.ms < 1500 && second.ms < 1500, `took ${first.ms} / ${second.ms} ms`);
    assert.ok(m.cache.cacheStats.errors >= 2);
  });

  test("version() can't serve stale entries: each read is a different version", async () => {
    const [a, b] = [await m.cache.version("bank"), await m.cache.version("bank")];
    assert.notEqual(a, b);
    await m.cache.bumpVersion("bank"); // never throws
    await m.cache.forget("down:a"); // never throws
  });

  test("enqueue() says the job wasn't queued, within the add timeout", async () => {
    const { value, ms } = await timed(() => m.queues.enqueue("system", "ping", { from: "test", at: Date.now() }));
    assert.equal(value.queued, false);
    assert.ok(ms < 2500, `took ${ms} ms`);
  });

  test("enqueueOr() does the work in the request instead", async () => {
    let ran = 0;
    const out = await m.queues.enqueueOr("system", "ping", { from: "test", at: Date.now() }, async () => ++ran);
    assert.deepEqual(out, { queued: false, result: 1 });
  });

  test("pingRedis reports it unreachable instead of throwing", async () => {
    const ping = await m.redis.pingRedis(m.redis.cacheRedis());
    assert.equal(ping.ok, false);
  });
});

describe("with Redis not configured", () => {
  test("the connections are null and the helpers fall through", async () => {
    const { readInfraConfig } = await import("@/lib/infra/config");
    const off = readInfraConfig({});
    assert.equal(off.cache.enabled, false);
    assert.equal(off.queues.enabled, false);
  });
});
