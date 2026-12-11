import type Redis from "ioredis";
import { infra, type QueueName } from "@/lib/infra/config";
import type { LiveLoad } from "@/lib/infra/live-load";
import { whenReady } from "@/lib/infra/redis";

// Each worker process writes a short-lived note every few seconds saying it is
// alive, which queues it runs and whether it is holding heavy work for a live
// test. A worker that stops writing disappears from the list when its note
// expires. /api/health?detail=1 reads them.

export interface WorkerPresence {
  id: string;
  queues: QueueName[];
  heavyHeld: QueueName[];
  live: LiveLoad | null;
  startedAt: string;
  at: string;
}

export const PRESENCE_TTL_SECONDS = 30;
export const presenceKey = (id: string) => `${infra.redis.prefix}:w:${id}`;

const SERVED_FOR_MS = 5000;
let served: { at: number; queues: Set<QueueName> } | null = null;

/**
 * Whether a live worker runs this queue, from the presence notes (read at most
 * every 5 s). With Redis up but the worker down, a job would wait unseen: an
 * OTP code would never arrive. enqueueOr() asks first and does the work in the
 * request instead.
 */
export async function hasWorkerFor(redis: Redis | null, queue: QueueName): Promise<boolean> {
  if (!served || Date.now() - served.at > SERVED_FOR_MS) {
    const notes = await readPresence(redis);
    if (!Array.isArray(notes)) return false; // can't tell: don't count on a worker (and don't remember it)
    served = { at: Date.now(), queues: new Set(notes.flatMap((n) => n.queues)) };
  }
  return served.queues.has(queue);
}

/** Forgets the remembered answer (tests). */
export const forgetWorkers = () => void (served = null);

export async function readPresence(redis: Redis | null): Promise<WorkerPresence[] | { error: string }> {
  if (!redis) return { error: "queues are off" };
  if (!(await whenReady(redis, 2000))) return { error: `Redis not connected (${redis.status})` };
  try {
    const keys: string[] = [];
    let cursor = "0";
    do {
      const [next, batch] = await redis.scan(cursor, "MATCH", presenceKey("*"), "COUNT", 100);
      cursor = next;
      keys.push(...batch);
    } while (cursor !== "0" && keys.length < 1000);
    if (!keys.length) return [];
    const values = await redis.mget(...keys);
    return values.flatMap((v) => (v ? [JSON.parse(v) as WorkerPresence] : []));
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
