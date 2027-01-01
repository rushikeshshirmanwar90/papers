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
  system: {
    ping: { from: string; at: number };
    /** Every morning: reminds tuition owners whose plan ends soon, has expired or is paused (lib/plan-reminders.ts). */
    planReminders: Record<string, never>;
  };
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
  xp: {
    /** Participation XP for one finished test attempt (lib/engagement/rules.ts). `at` is when it was earned. */
    test: { attempt: { testId: string; studentId: string; tuitionId: string; batchId: string | null; startedAt: string; submittedAt: string }; at: string };
    /** Nightly: question difficulty from first-try answers (lib/difficulty), when DIFFICULTY_CALIBRATION=true. */
    calibrate: Record<string, never>;
  };
  /** Things that happen at a test's times instead of on the next request (lib/test-jobs.ts). */
  tests: {
    /** At closesAt: scores what is left and releases the results. */
    close: { testId: string };
    /** At an attempt's deadline: submits it if its time is still up. */
    deadline: { testId: string; attemptId: string };
    /** 10 minutes before opensAt: tells the students (TEST_REMINDERS=true). */
    remind: { testId: string };
    /** Every few minutes: schedules whatever the jobs above missed (Redis lost, a deploy, tests from before). */
    sweep: Record<string, never>;
    /** Once results are released: every student's topics, and the AI content they need (lib/quest-ai/test-insights.ts). Light: code only. */
    insights: { testId: string };
  };
  /**
   * Quest AI content (lib/quest-ai/jobs.ts). Every job is keyed by what it makes, never by who asked,
   * so students asking for the same thing share one generation. Runs one at a time, and not while a
   * big test is live (a heavy queue).
   */
  ai: {
    /** A topic explanation at a level and mode. jobId: its topic key (explanation-store.ts topicKey). */
    topic: { cell: string; level: string | null; mode: string; force?: boolean };
    /** The mistake explanation of one question of a test. jobId: its question key (question-explain.ts). */
    question: { testId: string; index: number; force?: boolean };
    /** Re-teaching notes for a class's weak topic. jobId: notes id (teacher-notes.ts). */
    teacher: { testId: string; subject: string; chapter: string; topic: string; force?: boolean };
    /** At night: queues explanations of the topics tests use, then the rest of the syllabus, at the lowest priority. */
    pregenerate: Record<string, never>;
  };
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
  xp: { attempts: 5, backoff: { type: "exponential", delay: 5000 }, removeOnComplete: { age: HOUR, count: 2000 } },
  // A finished job is removed at once so its id is free: the same test can be
  // scheduled again (the sweep re-adds any that is still needed).
  tests: { attempts: 5, backoff: { type: "exponential", delay: 5000 }, removeOnComplete: true, removeOnFail: { age: DAY, count: 1000 } },
  // A generation takes minutes: two tries (a reply that fails its checks is tried once more). A finished
  // job is kept a day so a student polling it gets its result; its content is stored for good anyway.
  ai: { attempts: 2, backoff: { type: "fixed", delay: 60_000 }, removeOnComplete: { age: DAY, count: 5000 }, removeOnFail: { age: DAY, count: 2000 } },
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

/**
 * enqueueOr for many jobs of one name, added in one round trip (1,000 XP awards
 * at a results release). When they can't all be queued, `inline` runs for all
 * of them instead; the jobs must be idempotent (a jobId) for that to be safe.
 */
export async function enqueueManyOr<Q extends QueueName, N extends JobName<Q>>(
  queue: Q,
  name: N,
  jobs: { data: JobData[Q][N]; opts?: JobsOptions }[],
  inline: () => Promise<unknown>
): Promise<{ queued: boolean }> {
  if (!jobs.length) return { queued: true };
  const target = infra.queues.enabled && (await hasWorkerFor(queueRedis(), queue)) ? await queueOf(queue) : null;
  if (target) {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        target.addBulk(jobs.map((j) => ({ name, data: j.data, opts: j.opts }))),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`adding ${jobs.length} jobs to ${queue} took too long`)), infra.queues.addTimeoutMs * 2);
        }),
      ]);
      return { queued: true };
    } catch (error) {
      logRedisError("queue", error);
      dropQueue(queue);
    } finally {
      clearTimeout(timer);
    }
  }
  await inline();
  return { queued: false };
}

/**
 * A job that runs at `at` (at once if that has passed), under a fixed id.
 * replace: drop a waiting job with that id first, so a changed time wins
 * (a job already running can't be dropped; it re-reads the database anyway).
 * Without replace, an existing job with the id is kept. Never throws: with
 * Redis down nothing is scheduled, and the next request does the work, as it
 * did before queues.
 */
export async function schedule<Q extends QueueName, N extends JobName<Q>>(queue: Q, name: N, data: JobData[Q][N], at: Date, jobId: string, replace = false): Promise<Enqueued> {
  if (!infra.queues.enabled) return { queued: false, reason: "queues are off" };
  if (replace) await unschedule(queue, jobId);
  return enqueue(queue, name, data, { jobId, delay: Math.max(0, at.getTime() - Date.now()) });
}

/**
 * A job that repeats every `everyMs`, the first time now. Kept in Redis under
 * `id`, so every worker that calls this on start shares one schedule.
 */
export async function repeatEvery<Q extends QueueName, N extends JobName<Q>>(queue: Q, id: string, everyMs: number, name: N, data: JobData[Q][N]) {
  const target = await queueOf(queue);
  if (!target) return false;
  await target.upsertJobScheduler(id, { every: everyMs }, { name, data });
  return true;
}

/** Removes a schedule set by repeatEvery or repeatCron (e.g. a feature switched off again). No schedule: nothing happens. */
export async function stopRepeating(queue: QueueName, id: string) {
  const target = await queueOf(queue);
  if (!target) return false;
  return target.removeJobScheduler(id);
}

/** A job on a cron schedule (`pattern`, in time zone `tz`), kept in Redis under `id` like repeatEvery. */
export async function repeatCron<Q extends QueueName, N extends JobName<Q>>(queue: Q, id: string, pattern: string, tz: string, name: N, data: JobData[Q][N]) {
  const target = await queueOf(queue);
  if (!target) return false;
  await target.upsertJobScheduler(id, { pattern, tz }, { name, data });
  return true;
}

/** Removes a job that hasn't started, by id. Never throws. */
export async function unschedule(queue: QueueName, jobId: string) {
  const target = infra.queues.enabled ? await queueOf(queue) : null;
  await target?.remove(jobId).catch(() => 0);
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

export type JobInfo = { state: string; position?: number; result?: unknown; failedReason?: string; data?: unknown };

/**
 * A job's state, and its place in line while it waits (1: next; counts the job running now).
 * "missing" when it was never added or has been removed; "unreachable" without Redis.
 */
export async function jobInfo(queue: QueueName, id: string): Promise<JobInfo> {
  const target = await queueOf(queue);
  if (!target) return { state: "unreachable" };
  try {
    const job = await Job.fromId(target, id);
    if (!job) return { state: "missing" };
    const state = await job.getState();
    if (state === "completed") return { state, result: job.returnvalue, data: job.data };
    if (state === "failed") return { state, failedReason: job.failedReason, data: job.data };
    if (state === "active") return { state, position: 0, data: job.data };
    const waiting = await target.getJobs(["prioritized", "wait"], 0, 499, true);
    const index = waiting.findIndex((j) => j?.id === id);
    const active = await target.getActiveCount();
    return { state, position: (index < 0 ? waiting.length : index) + active + 1, data: job.data };
  } catch (error) {
    logRedisError("queue", error);
    return { state: "unreachable" };
  }
}

/**
 * Forgets a finished job (done or failed) so its id can be used again: an id is kept for a while
 * after the job ends, and adding it again in that time would do nothing. A waiting or running one
 * is left alone. Never throws.
 */
export async function clearFinished(queue: QueueName, id: string) {
  const target = infra.queues.enabled ? await queueOf(queue) : null;
  if (!target) return;
  try {
    const state = await target.getJobState(id);
    if (state === "completed" || state === "failed") await target.remove(id);
  } catch (error) {
    logRedisError("queue", error);
  }
}

/** Moves a waiting job up to `priority` (lower runs sooner), e.g. when a student starts waiting for it. Never throws. */
export async function promoteJob(queue: QueueName, id: string, priority: number) {
  const target = await queueOf(queue);
  if (!target) return false;
  try {
    const job = await Job.fromId(target, id);
    if (!job || (job.opts.priority ?? Infinity) <= priority || !["prioritized", "waiting"].includes(await job.getState())) return false;
    await job.changePriority({ priority });
    return true;
  } catch (error) {
    logRedisError("queue", error);
    return false;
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
