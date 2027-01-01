import { hostname } from "node:os";
import { Worker } from "bullmq";
import Redis from "ioredis";
import mongoose from "mongoose";
import { connectDB } from "@/lib/db";
import { infra, type QueueName } from "@/lib/infra/config";
import { presenceKey, PRESENCE_TTL_SECONDS, type WorkerPresence } from "@/lib/infra/presence";
import { queuePrefix, repeatCron, repeatEvery, stopRepeating } from "@/lib/infra/queues";
import { SWEEP_EVERY_MS } from "@/lib/test-jobs";
import { calibrationOn } from "@/lib/difficulty/jobs";
import { logRedisError } from "@/lib/infra/redis";
import { startLiveGuard } from "./guard";
import { hasHandlers, processorFor } from "./registry";

// The background worker. In Docker it is the same image as the API, started
// as `node dist/worker.js` (npm run build:worker makes it); while developing,
// `npm run worker:dev`.
//
// Which queues it runs and how many jobs at once come from the environment
// (lib/infra/config.ts): one worker can run every queue, or several can split
// them (WORKER_QUEUES=pdf on a machine with spare CPU, for instance). A queue
// with no handler yet is skipped. Heavy queues wait while a test is live
// (guard.ts).

const SHUTDOWN_MS = 25_000; // under the 30 s docker-compose gives a stopping container
const PRESENCE_EVERY_MS = 10_000;

async function main() {
  const url = infra.redis.queueUrl;
  if (!url) {
    console.error("[worker] Set REDIS_QUEUE_URL (or REDIS_URL): there is nowhere to read jobs from.");
    process.exit(1);
  }
  await connectDB();

  const id = `${hostname()}:${process.pid}`;
  const startedAt = new Date().toISOString();
  const workers = new Map<QueueName, Worker>();
  for (const name of infra.worker.queues) {
    if (!hasHandlers(name)) continue;
    const worker = new Worker(name, processorFor(name), {
      connection: { url, maxRetriesPerRequest: null, connectionName: `quest-worker-${name}` },
      prefix: queuePrefix(),
      name: id,
      concurrency: infra.queues.concurrency[name],
      // The limit is the queue's (kept in Redis), so it holds however many workers run it.
      ...(name === "mail" ? { limiter: { max: infra.queues.mailPerMinute, duration: 60_000 } } : {}),
      // Heavy queues are started by the live test guard once it has looked.
      autorun: !infra.liveTests.heavyQueues.includes(name),
    });
    worker.on("failed", (job, error) =>
      console.warn(`[worker] ${name}/${job?.name} ${job?.id} failed (try ${job?.attemptsMade ?? "?"} of ${job?.opts.attempts ?? 1}): ${error.message}`)
    );
    // While Redis is down this fires on every reconnect attempt: one line a minute is enough.
    worker.on("error", (error) => logRedisError(`worker ${name}`, error));
    workers.set(name, worker);
  }

  // The tests sweep: schedules any test job that is missing (lib/test-jobs.ts).
  if (workers.has("tests")) {
    await repeatEvery("tests", "tests-sweep", SWEEP_EVERY_MS, "sweep", {}).catch((error) =>
      console.warn("[worker] couldn't set the tests sweep:", error instanceof Error ? error.message : error)
    );
  }

  // Every night at 02:30 IST: question difficulty from first-try answers (lib/difficulty), once switched on.
  // The schedule lives in Redis, so switching it off removes it again.
  if (workers.has("xp")) {
    const set = calibrationOn()
      ? repeatCron("xp", "difficulty-calibrate", process.env.DIFFICULTY_CALIBRATION_CRON || "30 2 * * *", "Asia/Kolkata", "calibrate", {})
      : stopRepeating("xp", "difficulty-calibrate");
    await set.catch((error) => console.warn("[worker] couldn't set the difficulty calibration:", error instanceof Error ? error.message : error));
  }

  // Quest AI: every night, queue explanations of the topics tests use, then the rest of the syllabus.
  if (workers.has("ai") && process.env.QUEST_AI_PREGEN !== "false") {
    await repeatCron("ai", "ai-pregenerate", process.env.QUEST_AI_PREGEN_CRON || "0 1 * * *", "Asia/Kolkata", "pregenerate", {}).catch((error) =>
      console.warn("[worker] couldn't set the AI pre-generation:", error instanceof Error ? error.message : error)
    );
  }

  // Every morning at 09:00 IST: plan reminders to tuition owners (lib/plan-reminders.ts). PLAN_REMINDERS=false stops them.
  if (workers.has("system")) {
    const set = process.env.PLAN_REMINDERS !== "false"
      ? repeatCron("system", "plan-reminders", process.env.PLAN_REMINDERS_CRON || "0 9 * * *", "Asia/Kolkata", "planReminders", {})
      : stopRepeating("system", "plan-reminders");
    await set.catch((error) => console.warn("[worker] couldn't set the plan reminders:", error instanceof Error ? error.message : error));
  }

  const guard = startLiveGuard(workers);
  const heavy = [...workers.keys()].filter((name) => infra.liveTests.heavyQueues.includes(name));
  console.log(
    `[worker] ${id} running ${workers.size ? [...workers.keys()].map((n) => `${n}×${infra.queues.concurrency[n]}`).join(", ") : "no queues (none selected has handlers yet)"}; ` +
      `heavy: ${heavy.join(", ") || "none"}, held while ${infra.liveTests.pauseAt}+ students are in a test; key prefix "${infra.redis.prefix}"`
  );

  // Presence: a note that expires, so /api/health lists the workers alive now.
  const presence = new Redis(url, { connectionName: "quest-worker-presence", enableOfflineQueue: false, maxRetriesPerRequest: 1, retryStrategy: (n) => Math.min(n * 200, 5000) });
  presence.on("error", (error) => logRedisError("worker", error));
  const note = (): WorkerPresence => ({
    id,
    queues: [...workers.keys()],
    heavyHeld: guard.holding() ? heavy : [],
    live: guard.lastLoad(),
    startedAt,
    at: new Date().toISOString(),
  });
  const beat = () => presence.set(presenceKey(id), JSON.stringify(note()), "EX", PRESENCE_TTL_SECONDS).catch(() => {});
  const beating = setInterval(beat, PRESENCE_EVERY_MS);
  // Also as soon as Redis is (back) up, so the worker is listed again at once after an outage.
  presence.on("ready", () => void beat());

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`[worker] ${signal}: finishing running jobs (up to ${SHUTDOWN_MS / 1000} s)…`);
    guard.stop();
    clearInterval(beating);
    // Jobs still running after the limit are picked up again by the next worker (BullMQ's stalled-job check).
    await Promise.race([Promise.all([...workers.values()].map((w) => w.close())), new Promise((resolve) => setTimeout(resolve, SHUTDOWN_MS))]);
    await presence.del(presenceKey(id)).catch(() => {});
    presence.disconnect();
    await mongoose.disconnect().catch(() => {});
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((error) => {
  console.error("[worker] could not start:", error);
  process.exit(1);
});
