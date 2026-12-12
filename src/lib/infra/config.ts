// Every setting that depends on the server lives here, read from the
// environment, so moving to a bigger (or smaller) server is a change to .env,
// not to code. The defaults suit the target server: one Hostinger KVM 4
// (4 vCPU, 16 GB) running the API, MongoDB and Ollama together, so the model
// competes with students for the CPU. infra.env.example lists every variable,
// with the values for the KVM 1 (1 vCPU, 4 GB) used until the move.
//
// Nothing here is required: without a Redis URL the cache and the queues are
// off and the app works exactly as it did before Redis.

/** The queues, by name. The worker runs a handler for each (src/worker/registry.ts). */
export const QUEUE_NAMES = ["system", "mail", "push", "xp", "tests", "ai", "pdf"] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

/**
 * Jobs at once per worker process, per queue, unless QUEUE_<NAME>_CONCURRENCY says otherwise.
 * mail, push, xp and tests mostly wait on the network or MongoDB, so they run several at once.
 * ai is one: Ollama on a CPU makes one explanation at a time (two at once each run at half speed).
 * pdf is two: each is a Chrome tab (~300-500 MB and a core while it renders).
 */
const DEFAULT_CONCURRENCY: Record<QueueName, number> = { system: 1, mail: 4, push: 4, xp: 8, tests: 4, ai: 1, pdf: 2 };

type Env = Record<string, string | undefined>;

const has = (value: string | undefined): value is string => value !== undefined && value.trim() !== "";

function number(env: Env, name: string, fallback: number, min = 0): number {
  const raw = env[name];
  const n = Number(raw);
  return has(raw) && Number.isFinite(n) && n >= min ? n : fallback;
}

function queueList(env: Env, name: string, fallback: readonly QueueName[]): QueueName[] {
  const raw = env[name];
  if (!has(raw)) return [...fallback];
  if (raw.trim() === "all") return [...QUEUE_NAMES];
  if (raw.trim() === "none") return [];
  const names = raw.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !(QUEUE_NAMES as readonly string[]).includes(n));
  if (unknown.length) throw new Error(`${name} names unknown queues: ${unknown.join(", ")}. Known: ${QUEUE_NAMES.join(", ")}, all, none.`);
  return [...new Set(names)] as QueueName[];
}

export function readInfraConfig(env: Env = process.env) {
  // One Redis may serve both roles on a small server (REDIS_URL); two are
  // better (a cache may evict, a queue must not), so each role can be set apart.
  const cacheUrl = env.REDIS_CACHE_URL || env.REDIS_URL || null;
  const queueUrl = env.REDIS_QUEUE_URL || env.REDIS_URL || null;
  return {
    redis: {
      cacheUrl,
      queueUrl,
      /** Starts every key this app writes, so one Redis can serve several apps. */
      prefix: env.REDIS_PREFIX || "quest",
    },
    cache: {
      /** CACHE_DISABLED=true turns the cache off without removing Redis: every read goes to MongoDB. */
      enabled: !!cacheUrl && env.CACHE_DISABLED !== "true",
      /** A cache read slower than this counts as a miss, so Redis can never hold a request up. */
      timeoutMs: number(env, "CACHE_TIMEOUT_MS", 300, 50),
      /** How long a login's checks are reused by the exam routes (requireMember); writers forget them at once. */
      sessionSeconds: number(env, "SESSION_CACHE_SECONDS", 30, 1),
    },
    queues: {
      /** QUEUES_DISABLED=true sends nothing to the queues: the work is done in the request, as before. */
      enabled: !!queueUrl && env.QUEUES_DISABLED !== "true",
      /** Giving up on adding a job after this, and doing the work in the request instead. */
      addTimeoutMs: number(env, "QUEUE_ADD_TIMEOUT_MS", 1500, 100),
      concurrency: Object.fromEntries(
        QUEUE_NAMES.map((name) => [name, number(env, `QUEUE_${name.toUpperCase()}_CONCURRENCY`, DEFAULT_CONCURRENCY[name], 1)])
      ) as Record<QueueName, number>,
      /**
       * Emails sent per minute at most, across every worker: Gmail's SMTP
       * blocks an account that sends in bursts. Codes go first in the line.
       */
      mailPerMinute: number(env, "MAIL_PER_MINUTE", 20, 1),
    },
    worker: {
      /** Which queues this worker process runs: "all", "none" or a list. Several workers can split them. */
      queues: queueList(env, "WORKER_QUEUES", QUEUE_NAMES),
    },
    liveTests: {
      /**
       * Queues that use a lot of CPU on this server. While a test with at least
       * pauseAt students is live (or about to open) their workers take no new
       * jobs, so the students' requests get the CPU. Jobs wait; none is lost.
       * ai is heavy because Ollama runs on this same server: a generation
       * keeps three cores busy for a minute or more.
       */
      heavyQueues: queueList(env, "HEAVY_QUEUES", ["pdf", "ai"]),
      pauseAt: number(env, "LIVE_TEST_PAUSE_AT", 50, 1),
      /** A test opening within this many minutes already counts as live. */
      leadMinutes: number(env, "LIVE_TEST_LEAD_MINUTES", 5, 0),
      /** How often the worker looks for live tests. */
      checkSeconds: number(env, "LIVE_TEST_CHECK_SECONDS", 30, 5),
    },
  };
}

export type InfraConfig = ReturnType<typeof readInfraConfig>;

export const infra: InfraConfig = readInfraConfig();
