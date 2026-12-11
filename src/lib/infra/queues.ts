import { Job, Queue, type JobsOptions } from "bullmq";
import type { PushMessage } from "@/lib/push";
import { infra, QUEUE_NAMES, type QueueName } from "@/lib/infra/config";
import { hasWorkerFor } from "@/lib/infra/presence";
import { logRedisError, queueRedis, whenReady } from "@/lib/infra/redis";
import type { Sealed } from "@/lib/infra/seal";

// Adding jobs from the API. The worker process (src/worker/main.ts) runs them.
//
// Adding never holds a request up for long and never fails it: when the queues
// are off or Redis can't take the job within QUEUE_ADD_TIMEOUT_MS, enqueue()
// says so and enqueueOr() does the work in the request instead, exactly as the
// app did before there were queues.
//
// Every job a step adds should be safe to run twice (a retry, or the fallback
// racing a slow add): give it a deterministic jobId where the work must happen
// once, so a second add of the same id is ignored. Custom ids can't contain
// ":" (BullMQ's own separator): use "-".

/** The jobs of each queue and the data each takes. Each step adds its own jobs here and a handler in src/worker/registry.ts. */
export interface JobData {
  system: { ping: { from: string; at: number } };
  /** Every email carries a secret (a password or a code), so the whole email is sealed (lib/infra/seal.ts). */
  mail: {
    /** A new student's welcome email; invitationStatus follows it. */
    welcome: { userId: string; mail: Sealed };
    /** A fresh invitation: the new password takes effect only once the email is sent. Sealed: { mail, password }. */
    invitation: { userId: string; secret: Sealed };
    /** A one-time code; its EmailCode row is removed if it can't be sent, so another can be asked for at once. */
    code: { codeId: string; mail: Sealed };
  };
  push: {
    /**
     * Sends a message to every phone of these users, 100 phones per call to
     * Expo. The worker stores the phones it found and how many it has sent
     * (tokens, sent), so a retry carries on where it stopped and nobody gets
     * the notification twice.
     */
    users: { userIds: string[]; message: PushMessage; tokens?: string[]; sent?: number; tickets?: [string, string][] };
    /** Reads Expo's receipts ~15 min later and forgets phones the app was removed from. [ticket id, token] pairs. */
    receipts: { tickets: [string, string][] };
  };
  xp: Record<never, never>;
  tests: Record<never, never>;
  ai: Record<never, never>;
  pdf: Record<never, never>;
}
export type JobName<Q extends QueueName> = keyof JobData[Q] & string;

const HOUR = 3600;
const DAY = 24 * HOUR;
/** Kept long enough to look into (Bull Board, /api/health), then removed so Redis stays small. */
const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: "exponential", delay: 10_000 },
  removeOnComplete: { age: DAY, count: 1000 },
  removeOnFail: { age: 7 * DAY, count: 5000 },
};
/** Per-queue changes to the defaults, set by the step that adds the queue's jobs. */
const QUEUE_JOB_OPTIONS: Partial<Record<QueueName, JobsOptions>> = {
  system: { attempts: 1, removeOnComplete: { count: 100 }, removeOnFail: { count: 100 } },
  // 30 s, 1, 2, 4 min: rides out a short Gmail or network hiccup. A sent
  // email's job is removed at once (it is sealed, but needn't stay).
  mail: { attempts: 5, backoff: { type: "exponential", delay: 30_000 }, removeOnComplete: true, removeOnFail: { age: DAY, count: 1000 } },
  push: { attempts: 4, backoff: { type: "exponential", delay: 15_000 } },
};

/** Where every queue's keys live in Redis; the worker uses the same. */
export const queuePrefix = () => `${infra.redis.prefix}:q`;

const queues = new Map<QueueName, Queue>();

/**
 * The queue, on a connection that is ready. A BullMQ Queue made while its
 * connection is still opening fails for good, so none is made until the
 * connection is up, and one whose add failed is dropped (dropQueue) and made
 * again next time.
 */
async function queueOf(name: QueueName): Promise<Queue | null> {
  const connection = queueRedis();
  if (!connection || !(await whenReady(connection, infra.queues.addTimeoutMs))) return null;
  let queue = queues.get(name);
  if (!queue) {
    queue = new Queue(name, {
      connection,
      prefix: queuePrefix(),
      // Fail at once when Redis isn't ready instead of waiting for it.
      skipWaitingForReady: true,
      defaultJobOptions: { ...DEFAULT_JOB_OPTIONS, ...QUEUE_JOB_OPTIONS[name] },
    });
    queue.on("error", (error) => logRedisError("queue", error));
    queues.set(name, queue);
  }
  return queue;
}

function dropQueue(name: QueueName) {
  const queue = queues.get(name);
  queues.delete(name);
  // The connection is shared, so closing the Queue leaves it open.
  void queue?.close().catch(() => {});
}

export type Enqueued = { queued: true; id: string } | { queued: false; reason: string };

/** Adds a job. Never throws: { queued: false } when the queues are off or Redis didn't take it in time. */
export async function enqueue<Q extends QueueName, N extends JobName<Q>>(queue: Q, name: N, data: JobData[Q][N], opts?: JobsOptions): Promise<Enqueued> {
  if (!infra.queues.enabled) return { queued: false, reason: "queues are off" };
  const target = await queueOf(queue);
  if (!target) return { queued: false, reason: "Redis isn't reachable" };
  let timer: NodeJS.Timeout | undefined;
  try {
    const job = await Promise.race([
      target.add(name, data, opts),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`adding to ${queue} took over ${infra.queues.addTimeoutMs} ms`)), infra.queues.addTimeoutMs);
      }),
    ]);
    return { queued: true, id: String(job.id) };
  } catch (error) {
    logRedisError("queue", error);
    dropQueue(queue);
    return { queued: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Adds a job, or, when that isn't possible, runs `inline` now in the request,
 * so the work happens either way. `inline` must do what the job's handler does.
 * "Possible" includes a live worker running the queue (hasWorkerFor): with the
 * worker down, a queued job would only wait.
 */
export async function enqueueOr<Q extends QueueName, N extends JobName<Q>, R>(
  queue: Q,
  name: N,
  data: JobData[Q][N] | (() => JobData[Q][N]),
  inline: () => Promise<R>,
  opts?: JobsOptions
): Promise<{ queued: true; id: string } | { queued: false; result: R }> {
  // data may be a function, so sealing (or other work for the job only) is skipped when it runs inline.
  const added: Enqueued = !infra.queues.enabled
    ? { queued: false, reason: "queues are off" }
    : !(await hasWorkerFor(queueRedis(), queue))
      ? { queued: false, reason: `no worker runs ${queue}` }
      : await enqueue(queue, name, typeof data === "function" ? (data as () => JobData[Q][N])() : data, opts);
  if (added.queued) return added;
  return { queued: false, result: await inline() };
}

export type JobOutcome = { state: string; result?: unknown; failedReason?: string };

/**
 * Waits up to timeoutMs for a job to finish and returns its result, by asking
 * Redis every 150 ms (no extra connection). Returns the job's state so far when
 * it hasn't finished in time.
 */
export async function waitForJob(queue: QueueName, id: string, timeoutMs: number): Promise<JobOutcome> {
  const target = await queueOf(queue);
  if (!target) return { state: "Redis isn't reachable" };
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    // The state first, then the job: a job read before it finished has no result yet.
    const state = await target.getJobState(id);
    if (state === "unknown") return { state: "missing" };
    if (state === "completed" || state === "failed") {
      const job = await Job.fromId(target, id);
      return state === "completed" ? { state, result: job?.returnvalue } : { state, failedReason: job?.failedReason };
    }
    if (Date.now() >= deadline) return { state };
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

/** Jobs waiting, running, delayed and failed in each queue (for /api/health?detail=1). */
export async function queueCounts() {
  const out: Partial<Record<QueueName, Record<string, number> | { error: string }>> = {};
  for (const name of QUEUE_NAMES) {
    const queue = await queueOf(name);
    if (!queue) continue;
    out[name] = await queue.getJobCounts("waiting", "prioritized", "active", "delayed", "failed").catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
  }
  return out;
}

/** Closes the API's queues (tests and shutdown). */
export async function closeQueues() {
  const open = [...queues.values()];
  queues.clear();
  await Promise.all(open.map((q) => q.close().catch(() => {})));
}
