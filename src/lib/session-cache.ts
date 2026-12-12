import { Types } from "mongoose";
import type { SessionUser } from "@/lib/auth";
import { cached, forget } from "@/lib/infra/cache";
import { infra } from "@/lib/infra/config";
import Tuition from "@/models/Tuition";
import User from "@/models/User";

// What requireMember checks on every exam request, kept in Redis for a few
// seconds (SESSION_CACHE_SECONDS) instead of two MongoDB reads per request.
//
// The promise in auth.ts still holds: turning an account or a tuition off,
// a password change, leaving a tuition or changing batch take effect at once,
// because every writer of these fields calls forgetSession / forgetTuition.
// When adding a writer of one of SESSION_FIELDS or of a Tuition's `active`,
// call them too. The TTL bounds anything missed (or a Redis that was down when
// the writer tried to forget).

/** The user fields a cached session carries: all the exam routes read. */
export const SESSION_FIELDS = ["_id", "role", "tuitionId", "batchId", "active", "accountStatus", "mustChangePassword", "tokenVersion"] as const;

const userKey = (userId: string) => `session:${userId}`;
const tuitionKey = (tuitionId: string) => `tuition-on:${tuitionId}`;

type Stored = Omit<SessionUser, "_id" | "tuitionId" | "batchId"> & { _id: string; tuitionId: string | null; batchId?: string | null };

const objectId = (id: string | null | undefined) => (id ? new Types.ObjectId(id) : null);

/** The user's session fields, or null when there is no such user. */
export async function sessionUser(userId: string): Promise<SessionUser | null> {
  if (!Types.ObjectId.isValid(userId)) return null;
  const stored = await cached<Stored | null>(userKey(userId), infra.cache.sessionSeconds, async () =>
    (await User.findById(userId).select(SESSION_FIELDS.join(" ")).lean<Stored>()) ?? null
  );
  if (!stored) return null;
  // Stored as JSON: the ids come back as strings.
  return { ...stored, _id: new Types.ObjectId(String(stored._id)), tuitionId: objectId(stored.tuitionId), batchId: objectId(stored.batchId) } as SessionUser;
}

/** Whether the tuition exists and is turned on. */
export const tuitionActive = (tuitionId: string) =>
  cached(tuitionKey(tuitionId), infra.cache.sessionSeconds, async () => !!(await Tuition.exists({ _id: tuitionId, active: true })));

// A request that read MongoDB just before the write may store the old value
// just after the first delete, so the keys are deleted again a moment later.
const AGAIN_MS = 1500;

function forgetTwice(keys: string[]) {
  if (!keys.length) return Promise.resolve();
  setTimeout(() => void forget(...keys), AGAIN_MS).unref?.();
  return forget(...keys);
}

/** Call after changing a user's session fields (or deleting them), once the write is done. Never throws. */
export const forgetSession = (...userIds: unknown[]) => forgetTwice(userIds.filter(Boolean).map((id) => userKey(String(id))));

/** Call after turning a tuition on or off, or deleting it. Never throws. */
export const forgetTuition = (tuitionId: unknown) => forgetTwice([tuitionKey(String(tuitionId))]);
