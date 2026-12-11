import Redis from "ioredis";
import { infra } from "@/lib/infra/config";

// Redis connections for the API. Two roles, possibly two servers
// (lib/infra/config.ts):
//  - cache: copies of data whose source is MongoDB. Every command fails fast
//    when Redis is slow or down, and callers then read MongoDB as before.
//  - queue: where jobs are added (lib/infra/queues.ts). Adding fails fast too,
//    and the work is then done in the request as before.
// Workers open their own connections (src/worker/main.ts).

interface Clients {
  cache?: Redis;
  queue?: Redis;
}

declare global {
  // Kept on global so a hot reload in development doesn't open new connections.
  // eslint-disable-next-line no-var
  var _questRedis: Clients | undefined;
}

const clients: Clients = global._questRedis ?? {};
global._questRedis = clients;

// While Redis is down every command fails; one line a minute per role is enough.
const lastLogged = new Map<string, number>();
export function logRedisError(role: string, error: unknown) {
  const now = Date.now();
  if (now - (lastLogged.get(role) ?? 0) < 60_000) return;
  lastLogged.set(role, now);
  console.warn(`[redis:${role}] ${error instanceof Error ? error.message : String(error)} (the app carries on without it)`);
}

// How each connection's very first attempt went (see whenReady).
const firstConnect = new WeakMap<Redis, { settled: boolean; promise: Promise<boolean> }>();

function connect(url: string, role: string, commandTimeout?: number): Redis {
  const client = new Redis(url, {
    connectionName: `quest-${role}`,
    // Fail at once while disconnected instead of queueing commands in memory.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    commandTimeout,
    // Keep trying to reconnect, at most every 5 s.
    retryStrategy: (times) => Math.min(times * 200, 5000),
  });
  let settle!: (ok: boolean) => void;
  const first = { settled: false, promise: new Promise<boolean>((resolve) => (settle = resolve)) };
  const done = (ok: boolean) => {
    if (first.settled) return;
    first.settled = true;
    settle(ok);
  };
  firstConnect.set(client, first);
  client.once("ready", () => done(true));
  client.once("close", () => done(false));
  client.on("error", (error) => {
    done(false);
    logRedisError(role, error);
  });
  return client;
}

/**
 * Whether the connection can take a command now. Only its very first attempt
 * is waited for (up to `ms`), so the first requests after a start don't miss
 * Redis just because it was still connecting; once that attempt is over, a
 * connection that isn't ready (Redis down, reconnecting) answers false at once.
 */
export async function whenReady(client: Redis, ms: number): Promise<boolean> {
  if (client.status === "ready") return true;
  const first = firstConnect.get(client);
  if (!first || first.settled) return false;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([first.promise, new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** The cache connection, or null when the cache is off (no Redis URL, or CACHE_DISABLED). */
export function cacheRedis(): Redis | null {
  if (!infra.cache.enabled || !infra.redis.cacheUrl) return null;
  return (clients.cache ??= connect(infra.redis.cacheUrl, "cache", infra.cache.timeoutMs));
}

/** The connection jobs are added through, or null when the queues are off (no Redis URL, or QUEUES_DISABLED). */
export function queueRedis(): Redis | null {
  if (!infra.queues.enabled || !infra.redis.queueUrl) return null;
  return (clients.queue ??= connect(infra.redis.queueUrl, "queue", infra.queues.addTimeoutMs));
}

/** Round-trip time to a Redis, in ms, or the reason it can't be reached. */
export async function pingRedis(client: Redis | null): Promise<{ ok: true; ms: number } | { ok: false; error: string }> {
  if (!client) return { ok: false, error: "not configured" };
  if (!(await whenReady(client, 2000))) return { ok: false, error: `not connected (${client.status})` };
  const started = performance.now();
  try {
    await client.ping();
    return { ok: true, ms: Math.round(performance.now() - started) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Closes the API's connections (tests and shutdown). */
export async function closeRedis() {
  const open = [clients.cache, clients.queue].filter((c): c is Redis => !!c);
  delete clients.cache;
  delete clients.queue;
  await Promise.all(open.map((c) => c.quit().catch(() => c.disconnect())));
}
