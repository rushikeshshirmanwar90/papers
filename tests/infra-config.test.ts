// Redis/BullMQ step 1: the settings that move with the server
// (lib/infra/config.ts) and the live-test rule for heavy work. No database or
// Redis needed. Run with: npm test
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { QUEUE_NAMES, readInfraConfig } from "@/lib/infra/config";
import { shouldPauseHeavy } from "@/lib/infra/live-load";

describe("infra settings", () => {
  test("with no Redis URL the cache and queues are off, and every default suits the shared KVM 4 (API + MongoDB + Ollama)", () => {
    const c = readInfraConfig({});
    assert.equal(c.cache.enabled, false);
    assert.equal(c.queues.enabled, false);
    assert.equal(c.redis.prefix, "quest");
    assert.deepEqual(c.worker.queues, [...QUEUE_NAMES]);
    // Ollama shares the CPU with the students, so AI work waits during a live test, like PDFs.
    assert.deepEqual(c.liveTests.heavyQueues, ["pdf", "ai"]);
    assert.equal(c.liveTests.pauseAt, 50);
    assert.deepEqual(c.queues.concurrency, { system: 1, mail: 4, push: 4, xp: 8, tests: 4, ai: 1, pdf: 2 });
  });

  test("the KVM 1 values from infra.env.example still apply through the environment", () => {
    const c = readInfraConfig({ QUEUE_MAIL_CONCURRENCY: "2", QUEUE_PUSH_CONCURRENCY: "2", QUEUE_XP_CONCURRENCY: "4", QUEUE_TESTS_CONCURRENCY: "2", QUEUE_PDF_CONCURRENCY: "1", HEAVY_QUEUES: "pdf", LIVE_TEST_PAUSE_AT: "20" });
    assert.deepEqual(c.queues.concurrency, { system: 1, mail: 2, push: 2, xp: 4, tests: 2, ai: 1, pdf: 1 });
    assert.deepEqual(c.liveTests.heavyQueues, ["pdf"]);
    assert.equal(c.liveTests.pauseAt, 20);
  });

  test("one REDIS_URL serves both roles; separate URLs win over it", () => {
    const one = readInfraConfig({ REDIS_URL: "redis://r:6379" });
    assert.equal(one.redis.cacheUrl, "redis://r:6379");
    assert.equal(one.redis.queueUrl, "redis://r:6379");
    assert.ok(one.cache.enabled && one.queues.enabled);
    const two = readInfraConfig({ REDIS_URL: "redis://r", REDIS_CACHE_URL: "redis://c", REDIS_QUEUE_URL: "redis://q" });
    assert.equal(two.redis.cacheUrl, "redis://c");
    assert.equal(two.redis.queueUrl, "redis://q");
  });

  test("kill switches turn a role off without removing Redis", () => {
    const c = readInfraConfig({ REDIS_URL: "redis://r", CACHE_DISABLED: "true", QUEUES_DISABLED: "true" });
    assert.equal(c.cache.enabled, false);
    assert.equal(c.queues.enabled, false);
  });

  test("worker queues, concurrency and live-test limits come from the environment", () => {
    const c = readInfraConfig({ WORKER_QUEUES: "pdf, ai ,pdf", QUEUE_PDF_CONCURRENCY: "3", HEAVY_QUEUES: "pdf,ai", LIVE_TEST_PAUSE_AT: "150" });
    assert.deepEqual(c.worker.queues, ["pdf", "ai"]);
    assert.equal(c.queues.concurrency.pdf, 3);
    assert.deepEqual(c.liveTests.heavyQueues, ["pdf", "ai"]);
    assert.equal(c.liveTests.pauseAt, 150);
    assert.deepEqual(readInfraConfig({ WORKER_QUEUES: "none" }).worker.queues, []);
    assert.deepEqual(readInfraConfig({ HEAVY_QUEUES: "none" }).liveTests.heavyQueues, []);
  });

  test("a bad number falls back to the default; an unknown queue name is refused", () => {
    const c = readInfraConfig({ QUEUE_MAIL_CONCURRENCY: "zero", LIVE_TEST_PAUSE_AT: "-4", CACHE_TIMEOUT_MS: "1" });
    assert.equal(c.queues.concurrency.mail, 4);
    assert.equal(c.liveTests.pauseAt, 50);
    assert.equal(c.cache.timeoutMs, 300);
    assert.throws(() => readInfraConfig({ WORKER_QUEUES: "mail,emails" }), /unknown queues: emails/);
  });
});

describe("heavy work during live tests", () => {
  test("held once students in a test plus those about to start reach the limit", () => {
    assert.equal(shouldPauseHeavy({ studentsInProgress: 0, studentsStartingSoon: 0 }, 20), false);
    assert.equal(shouldPauseHeavy({ studentsInProgress: 19, studentsStartingSoon: 0 }, 20), false);
    assert.equal(shouldPauseHeavy({ studentsInProgress: 12, studentsStartingSoon: 8 }, 20), true);
    assert.equal(shouldPauseHeavy({ studentsInProgress: 0, studentsStartingSoon: 500 }, 20), true);
  });
});
