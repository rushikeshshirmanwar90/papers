import mongoose from "mongoose";
import { NextResponse, type NextRequest } from "next/server";
import { requireAdmin } from "@/lib/admin";
import { aiStatus } from "@/lib/ai-learning/explain";
import { route } from "@/lib/http";
import { cacheStats } from "@/lib/infra/cache";
import { infra } from "@/lib/infra/config";
import { liveLoad } from "@/lib/infra/live-load";
import { readPresence } from "@/lib/infra/presence";
import { enqueue, queueCounts, waitForJob } from "@/lib/infra/queues";
import { cacheRedis, pingRedis, queueRedis } from "@/lib/infra/redis";

export const dynamic = "force-dynamic";

/**
 * GET /api/health: { ok: true } while the server answers (for uptime checks;
 * touches nothing).
 *
 * GET /api/health?detail=1 (admin: X-Admin-Key or the admin console): MongoDB,
 * both Redis connections, the workers alive now and whether they are holding
 * heavy work for a live test, each queue's jobs, this process's cache counts,
 * and how many students are in a test. Check it before a deploy: restart the
 * API only when no test is live. Add &ping=1 to send a job through a worker
 * and back.
 */
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get("detail") !== "1") return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  return detailed(req, undefined);
}

const detailed = route(async (req) => {
  await requireAdmin(req);
  const mongoStarted = performance.now();
  await mongoose.connection.db!.admin().ping();
  const mongo = { ok: true, ms: Math.round(performance.now() - mongoStarted) };

  const [cache, queue, workers, queues, live, ai] = await Promise.all([
    pingRedis(cacheRedis()),
    pingRedis(queueRedis()),
    readPresence(queueRedis()),
    queueCounts(),
    liveLoad(),
    aiStatus(),
  ]);

  let roundTrip: unknown;
  if (req.nextUrl.searchParams.get("ping") === "1") {
    // A monotonic clock: the wall clock can be stepped while the job is out.
    const started = performance.now();
    const added = await enqueue("system", "ping", { from: "health", at: Date.now() });
    const outcome = added.queued ? await waitForJob("system", added.id, 5000) : added;
    roundTrip = { ...outcome, ms: Math.round(performance.now() - started) };
  }

  return NextResponse.json(
    {
      ok: true,
      mongo,
      redis: { cache, queue },
      settings: {
        cache: infra.cache.enabled ? "on" : "off",
        queues: infra.queues.enabled ? "on" : "off",
        heavyQueues: infra.liveTests.heavyQueues,
        holdHeavyFromStudents: infra.liveTests.pauseAt,
      },
      live,
      ai,
      workers,
      queues,
      cacheStats,
      ...(roundTrip ? { roundTrip } : {}),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
});
