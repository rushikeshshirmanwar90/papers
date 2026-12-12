import { HttpError } from "@/lib/http";
import { infra } from "@/lib/infra/config";
import { cacheRedis, logRedisError, whenReady } from "@/lib/infra/redis";

// How many new AI explanations a student may ask the model for (Quest AI plan §5.7).
// Stored explanations are never limited: only a request that makes the model work counts.
//
// Two limits: a burst limit (6 a minute, as before) and a daily cap (15 by default,
// QUEST_AI_DAILY_CAP). They are kept in Redis so they hold across every web process;
// with Redis off or down they fall back to this process's memory, as before.

export const PER_MINUTE = 6;
export const dailyCap = () => {
  const n = Number(process.env.QUEST_AI_DAILY_CAP);
  return Number.isInteger(n) && n > 0 ? n : 15;
};

const memory = new Map<string, { count: number; until: number }>();
export const resetLimits = () => memory.clear();

function memoryHit(key: string, windowMs: number, now: number) {
  const entry = memory.get(key);
  if (!entry || entry.until <= now) {
    memory.set(key, { count: 1, until: now + windowMs });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

/** Counts one hit in a window and returns the count so far: Redis when it can, else memory. */
async function hit(key: string, windowSeconds: number, now: number): Promise<number> {
  const redis = cacheRedis();
  if (redis && (await whenReady(redis, 200))) {
    try {
      const full = `${infra.redis.prefix}:ai-limit:${key}`;
      const [[, count]] = (await redis.multi().incr(full).expire(full, windowSeconds, "NX").exec()) as [[Error | null, number]];
      return count;
    } catch (error) {
      logRedisError("cache", error);
    }
  }
  return memoryHit(key, windowSeconds * 1000, now);
}

const today = (now: number) => new Date(now + 5.5 * 3600_000).toISOString().slice(0, 10); // the day in India

/**
 * Takes one new generation for a student, or throws 429. `student` is an opaque key
 * ("me:<userId>"); it never reaches the model.
 */
export async function takeGeneration(student: string, now = Date.now()) {
  const minute = Math.floor(now / 60_000);
  if ((await hit(`min:${student}:${minute}`, 60, now)) > PER_MINUTE) throw new HttpError(429, "Please wait a minute before asking for another explanation.");
  if ((await hit(`day:${student}:${today(now)}`, 26 * 3600, now)) > dailyCap()) {
    throw new HttpError(429, `You've asked for ${dailyCap()} new explanations today. Ones already written still open at once; new ones are back tomorrow.`);
  }
}
