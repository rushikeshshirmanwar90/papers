import type { Worker } from "bullmq";
import { infra, type QueueName } from "@/lib/infra/config";
import { liveLoad, shouldPauseHeavy, type LiveLoad } from "@/lib/infra/live-load";

// Keeps live tests fast: while enough students are mid-test (or a test with
// enough students is about to open), the heavy queues' workers take no new
// jobs, so the API gets the CPU. A job already running finishes; waiting jobs
// stay queued and run once the test is over. Nothing is dropped.
//
// Heavy workers are created with autorun off and only started by the first
// check that finds no live test. The pause is this process's own
// (Worker.pause), not the queue's, so a worker that dies can't leave a queue
// paused for good.

export interface Guard {
  stop(): void;
  /** Whether heavy work is held back right now (it is until the first check). */
  holding(): boolean;
  lastLoad(): LiveLoad | null;
}

export function startLiveGuard(workers: Map<QueueName, Worker>, opts = infra.liveTests): Guard {
  const heavy = [...workers].filter(([name]) => opts.heavyQueues.includes(name)).map(([, worker]) => worker);
  const started = new Set<Worker>();
  let holding: boolean | null = null; // null: not decided yet, heavy workers not started
  let last: LiveLoad | null = null;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let failures = 0;

  const release = (worker: Worker) => {
    if (started.has(worker)) return void worker.resume().catch(() => {});
    started.add(worker);
    worker.run().catch((error) => console.error(`[worker] ${worker.name} stopped:`, error));
  };
  const hold = (worker: Worker) => {
    // Takes no new job; one already running finishes.
    if (started.has(worker)) void worker.pause(true).catch(() => {});
  };

  const decide = (next: boolean, why: string) => {
    if (holding === next) return;
    holding = next;
    for (const worker of heavy) (next ? hold : release)(worker);
    if (heavy.length) console.log(`[worker] heavy queues ${next ? "held" : "running"} (${heavy.map((w) => w.name).join(", ")}): ${why}`);
  };

  const check = async () => {
    try {
      last = await liveLoad(new Date(), opts.leadMinutes);
      failures = 0;
      decide(shouldPauseHeavy(last, opts.pauseAt), `${last.studentsInProgress} students in a test, ${last.studentsStartingSoon} about to start (holding from ${opts.pauseAt})`);
    } catch (error) {
      // Can't tell: after two failed checks heavy work runs, as it did before the guard existed.
      failures++;
      console.warn("[worker] live test check failed:", error instanceof Error ? error.message : error);
      if (failures >= 2) decide(false, "live tests can't be checked");
    } finally {
      if (!stopped) timer = setTimeout(check, opts.checkSeconds * 1000);
    }
  };
  void check();

  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
    holding: () => holding !== false,
    lastLoad: () => last,
  };
}
