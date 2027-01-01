import { hostname } from "node:os";
import { UnrecoverableError, type Job, type Processor } from "bullmq";
import type { QueueName } from "@/lib/infra/config";
import type { JobData, JobName } from "@/lib/infra/queues";
import { MAIL_HANDLERS } from "@/lib/mail-jobs";
import { PUSH_HANDLERS } from "@/lib/push";
import { XP_HANDLERS } from "@/lib/engagement/rules";
import { DIFFICULTY_HANDLERS } from "@/lib/difficulty/jobs";
import { TEST_HANDLERS } from "@/lib/test-jobs";
import { AI_HANDLERS } from "@/lib/quest-ai/jobs";
import { sendPlanReminders } from "@/lib/plan-reminders";

// What the worker does for each job: one handler per job name, per queue. A
// step that adds a job adds its data type in lib/infra/queues.ts (JobData)
// and its handler here; the worker then runs it with no other change.
// `token` lets a handler put its own job off (job.moveToDelayed + DelayedError).

type Handlers = { [Q in QueueName]: { [N in JobName<Q>]: (data: JobData[Q][N], job: Job, token?: string) => Promise<unknown> } };

export const HANDLERS: Handlers = {
  system: {
    /** Proves the path from the API through Redis to a worker and back (/api/health?detail=1&ping=1). */
    ping: async (data) => ({ pong: Date.now(), from: data.from, by: `${hostname()}:${process.pid}` }),
    planReminders: async () => sendPlanReminders(),
  },
  mail: MAIL_HANDLERS,
  push: PUSH_HANDLERS,
  xp: { ...XP_HANDLERS, ...DIFFICULTY_HANDLERS },
  tests: TEST_HANDLERS,
  ai: AI_HANDLERS,
  pdf: {},
};

/** Whether the queue has any handler yet; a worker isn't started for one that hasn't. */
export const hasHandlers = (queue: QueueName) => Object.keys(HANDLERS[queue]).length > 0;

/** Runs a job of the queue by its name. An unknown name fails at once, without retries. */
export function processorFor(queue: QueueName): Processor {
  const handlers = HANDLERS[queue] as Record<string, (data: unknown, job: Job, token?: string) => Promise<unknown>>;
  return async (job, token) => {
    const handler = handlers[job.name];
    if (!handler) throw new UnrecoverableError(`The ${queue} queue has no job called "${job.name}".`);
    return handler(job.data, job, token);
  };
}
