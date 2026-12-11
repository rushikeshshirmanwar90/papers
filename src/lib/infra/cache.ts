import { infra } from "@/lib/infra/config";
import { cacheRedis, logRedisError, whenReady } from "@/lib/infra/redis";

// A read-through cache in Redis for data whose source stays MongoDB.
//
//   const filters = await cached(`filters:${await version("bank")}:${query}`, 3600, () => loadFilters(query));
//
// - Values are stored as JSON, so they come back in their JSON form: a Date
//   becomes a string and an ObjectId a hex string. Cache what goes into a
//   response, not mongoose documents.
// - It fails open: with no Redis, a slow one (CACHE_TIMEOUT_MS) or an error,
//   the value is loaded from MongoDB as if there were no cache.
// - Concurrent misses for the same key on this process share one load, so a
//   rush of identical requests reads MongoDB once.
// - Invalidation: delete keys with forget(), or put version(name) in the key
//   and bumpVersion(name) when the data changes (old entries then expire).

const PREFIX = () => `${infra.redis.prefix}:c:`;
const inflight = new Map<string, Promise<unknown>>();

/** What this process's cache has done since it started (shown by /api/health?detail=1). */
export const cacheStats = { hits: 0, misses: 0, errors: 0 };

export async function cached<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
  const redis = cacheRedis();
  if (!redis) return load();
  const full = PREFIX() + key;

  let stored: string | null = null;
  let reachable = await whenReady(redis, infra.cache.timeoutMs);
  if (!reachable) cacheStats.errors++;
  else {
    try {
      stored = await redis.get(full);
    } catch (error) {
      reachable = false;
      cacheStats.errors++;
      logRedisError("cache", error);
    }
  }
  if (stored !== null) {
    try {
      const value = JSON.parse(stored) as T;
      cacheStats.hits++;
      return value;
    } catch {
      // Unreadable entry: load it again and overwrite it.
    }
  }
  cacheStats.misses++;

  const running = inflight.get(full) as Promise<T> | undefined;
  if (running) return running;
  const loading = load()
    .then((value) => {
      if (reachable && value !== undefined) {
        redis.set(full, JSON.stringify(value), "EX", Math.max(1, Math.round(ttlSeconds))).catch((error) => {
          cacheStats.errors++;
          logRedisError("cache", error);
        });
      }
      return value;
    })
    .finally(() => inflight.delete(full));
  inflight.set(full, loading);
  return loading;
}

// Invalidation waits a little longer than a read for a fresh connection: an
// entry left behind is served until its TTL runs out.
const INVALIDATE_WAIT_MS = 2000;

/** Removes cached entries now, e.g. after the data they copy changed. Never throws. */
export async function forget(...keys: string[]) {
  const redis = cacheRedis();
  if (!redis || !keys.length || !(await whenReady(redis, INVALIDATE_WAIT_MS))) return;
  await redis.del(...keys.map((k) => PREFIX() + k)).catch((error) => logRedisError("cache", error));
}

const VERSION_KEY = (name: string) => `${PREFIX()}v:${name}`;

/**
 * The current version of a family of entries, for use inside cache keys: "0"
 * when it was never bumped. When it can't be read, a one-off value, so the
 * entry is a miss and nothing stale can be served.
 */
export async function version(name: string): Promise<string> {
  const unknown = () => `x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const redis = cacheRedis();
  if (!redis || !(await whenReady(redis, infra.cache.timeoutMs))) return unknown();
  try {
    return (await redis.get(VERSION_KEY(name))) ?? "0";
  } catch (error) {
    logRedisError("cache", error);
    return unknown();
  }
}

/** Retires every entry keyed with version(name). Never throws. */
export async function bumpVersion(name: string) {
  const redis = cacheRedis();
  if (!redis || !(await whenReady(redis, INVALIDATE_WAIT_MS))) return;
  await redis.incr(VERSION_KEY(name)).catch((error) => logRedisError("cache", error));
}
