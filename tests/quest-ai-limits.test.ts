// How many new AI explanations a student may ask the model for: 6 a minute, 15 a day (QUEST_AI_DAILY_CAP),
// the day ending at midnight India time. No Redis here: the limits fall back to this process's memory.
// Run with: npm test
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:1/unused"; // imported, never connected
delete process.env.REDIS_URL;
delete process.env.REDIS_CACHE_URL;
delete process.env.QUEST_AI_DAILY_CAP;

// Loaded after the settings above are cleared (a static import would be read first).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { takeGeneration, resetLimits, dailyCap, PER_MINUTE } = require("@/lib/quest-ai/limits") as typeof import("@/lib/quest-ai/limits");

const IST = 5.5 * 3600_000;
/** A moment in India: day 2026-12-18 at hh:mm (as UTC milliseconds). */
const at = (hh: number, mm = 0, day = 18) => Date.UTC(2026, 11, day, hh, mm) - IST;
const status = async (work: Promise<unknown>) => work.then(() => 200, (e: { status?: number }) => e.status ?? 500);

beforeEach(() => resetLimits());

describe("limits on new explanations", () => {
  test("six a minute, the seventh waits", async () => {
    assert.equal(PER_MINUTE, 6);
    for (let i = 0; i < 6; i++) assert.equal(await status(takeGeneration("me:a", at(10, 0))), 200);
    assert.equal(await status(takeGeneration("me:a", at(10, 0))), 429);
    assert.equal(await status(takeGeneration("me:a", at(10, 1))), 200, "the next minute is free");
  });

  test("fifteen a day by default, however slowly they are asked", async () => {
    assert.equal(dailyCap(), 15);
    for (let i = 0; i < 15; i++) assert.equal(await status(takeGeneration("me:a", at(8 + Math.floor(i / 5), (i % 5) * 10))), 200);
    const over = takeGeneration("me:a", at(12, 0));
    assert.equal(await status(over), 429);
    await assert.rejects(takeGeneration("me:a", at(12, 30)), /15 new explanations today/);
  });

  test("the day ends at midnight India time, not UTC", async () => {
    for (let i = 0; i < 15; i++) await takeGeneration("me:a", at(9, i * 3));
    // 00:10 in India on the 19th is still the 18th in UTC (18:40): a new day for the student.
    assert.equal(await status(takeGeneration("me:a", at(23, 59))), 429);
    assert.equal(await status(takeGeneration("me:a", at(0, 10, 19))), 200);
  });

  test("each student has their own count", async () => {
    for (let i = 0; i < 6; i++) await takeGeneration("me:a", at(10, 0));
    assert.equal(await status(takeGeneration("me:b", at(10, 0))), 200);
  });

  test("QUEST_AI_DAILY_CAP changes the cap; nonsense keeps 15", () => {
    for (const [value, expected] of [["3", 3], ["0", 15], ["-2", 15], ["abc", 15], ["", 15]] as const) {
      process.env.QUEST_AI_DAILY_CAP = value;
      assert.equal(dailyCap(), expected, value);
    }
    delete process.env.QUEST_AI_DAILY_CAP;
  });
});
