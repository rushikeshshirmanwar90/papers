import type { Types } from "mongoose";
import { infra } from "@/lib/infra/config";
import TestAttempt from "@/models/TestAttempt";
import TestRoom from "@/models/TestRoom";
import User from "@/models/User";

// How many students are taking a test right now, and how many are about to.
// The worker reads this every LIVE_TEST_CHECK_SECONDS and pauses its heavy
// queues while the number is high (src/worker/guard.ts), so students' requests
// get the CPU; /api/health?detail=1 shows it too. Read-only.

export interface LiveLoad {
  /** Attempts started and still running: not submitted, not paused, deadline not passed. */
  studentsInProgress: number;
  /** Students who may take a test opening within LIVE_TEST_LEAD_MINUTES. */
  studentsStartingSoon: number;
  openTests: number;
  testsStartingSoon: number;
  checkedAt: string;
}

type Room = {
  _id: Types.ObjectId;
  opensAt: Date;
  closesAt: Date;
  durationMinutes: number;
  batchId: Types.ObjectId;
  batchIds?: Types.ObjectId[];
  roster?: { allowed: boolean }[];
};

/** Extensions can keep an attempt running after its test closed; none runs this long. */
const LONGEST_EXTENSION_MS = 12 * 60 * 60 * 1000;

export async function liveLoad(now = new Date(), leadMinutes = infra.liveTests.leadMinutes): Promise<LiveLoad> {
  const soon = new Date(now.getTime() + leadMinutes * 60_000);
  const rooms = await TestRoom.find({
    opensAt: { $lte: soon },
    closesAt: { $gt: new Date(now.getTime() - LONGEST_EXTENSION_MS) },
    manuallyEndedAt: null,
  })
    .select("opensAt closesAt durationMinutes batchId batchIds roster.allowed")
    .lean<Room[]>();

  const started = rooms.filter((r) => r.opensAt <= now);
  const upcoming = rooms.filter((r) => r.opensAt > now);

  // One count per started room (few at a time), on the { testId, studentId } index.
  const counts = await Promise.all(
    started.map((room) =>
      TestAttempt.countDocuments({
        testId: room._id,
        submittedAt: null,
        suspendedAt: null,
        $or: [
          { individualDeadline: { $gt: now } },
          // Without an extension the time limit runs from the start, and nothing runs past closing.
          ...(room.closesAt > now ? [{ individualDeadline: null, startedAt: { $gt: new Date(now.getTime() - room.durationMinutes * 60_000) } }] : []),
        ],
      })
    )
  );

  // A selected audience is its roster; otherwise every active student of the test's batches.
  const rosterStudents = upcoming.reduce((n, r) => n + (Array.isArray(r.roster) ? r.roster.filter((s) => s.allowed).length : 0), 0);
  const batchIds = upcoming.filter((r) => !Array.isArray(r.roster)).flatMap((r) => (r.batchIds?.length ? r.batchIds : [r.batchId]));
  const batchStudents = batchIds.length ? await User.countDocuments({ role: "student", active: true, batchId: { $in: batchIds } }) : 0;

  return {
    studentsInProgress: counts.reduce((a, b) => a + b, 0),
    studentsStartingSoon: rosterStudents + batchStudents,
    openTests: started.filter((r) => r.closesAt > now).length,
    testsStartingSoon: upcoming.length,
    checkedAt: now.toISOString(),
  };
}

/** Whether heavy work should wait: enough students are mid-test, or about to start. */
export const shouldPauseHeavy = (load: Pick<LiveLoad, "studentsInProgress" | "studentsStartingSoon">, pauseAt = infra.liveTests.pauseAt) =>
  load.studentsInProgress + load.studentsStartingSoon >= pauseAt;
