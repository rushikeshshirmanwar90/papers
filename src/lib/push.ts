import { UnrecoverableError, type Job } from "bullmq";
import type { Types } from "mongoose";
import { enqueue, enqueueOr, type JobData } from "@/lib/infra/queues";
import NotificationLog from "@/models/NotificationLog";
import User from "@/models/User";

// Phone notifications through Expo's push service. Sending never fails the
// request that triggered it: problems are logged and the request goes on.
//
// The sending itself goes through the push queue, so a new test for 1,000
// students doesn't keep the teacher waiting on ten calls to Expo. When the
// queue can't take it (Redis or the worker down), it is sent in the request,
// as before. The worker also reads Expo's receipts 15 minutes later and
// forgets the phones the app was removed from.

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";
const TOKEN = /^(ExponentPushToken|ExpoPushToken)\[[^\]]+\]$/;
const PER_CALL = 100; // Expo takes at most 100 messages per call
const RECEIPTS_PER_CALL = 1000;
const RECEIPTS_AFTER_MS = 15 * 60_000; // Expo has them within ~15 minutes, and keeps them a day

export const isPushToken = (value: unknown): value is string => typeof value === "string" && TOKEN.test(value);

export interface PushMessage {
  title: string;
  body: string;
  /** Read by the app when the notification is tapped, e.g. { tab: "tests" }. */
  data?: Record<string, string>;
}

/** Sends the message to every phone of these users: through the push queue, or now when it can't take it. Never throws. */
export async function pushToUsers(userIds: (Types.ObjectId | string)[], message: PushMessage) {
  if (!userIds.length) return;
  await enqueueOr("push", "users", { userIds: userIds.map(String), message }, () => pushNow(userIds, message));
}

async function phonesOf(userIds: (Types.ObjectId | string)[]) {
  const users = await User.find({ _id: { $in: userIds }, active: true }).select("+pushTokens").lean<{ pushTokens?: { token: string }[] }[]>();
  return [...new Set(users.flatMap((u) => (u.pushTokens ?? []).map((t) => t.token)).filter(isPushToken))];
}

/** Forgets phones the app was removed from. */
async function forget(tokens: string[]) {
  if (tokens.length) await User.updateMany({ "pushTokens.token": { $in: tokens } }, { $pull: { pushTokens: { token: { $in: tokens } } } });
}

type Ticket = { status: "ok" | "error"; id?: string; message?: string; details?: { error?: string } };

/**
 * One call to Expo for up to 100 phones. Returns [ticket id, phone] for each
 * message Expo accepted. Throws when Expo didn't take the call: an
 * UnrecoverableError when trying again can't help (a 4xx other than 429).
 */
async function sendCall(tokens: string[], message: PushMessage): Promise<[string, string][]> {
  const res = await fetch(EXPO_PUSH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(tokens.map((to) => ({ to, title: message.title, body: message.body, data: message.data ?? {}, sound: "default", channelId: "default" }))),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const why = `Expo answered ${res.status}`;
    throw res.status >= 400 && res.status < 500 && res.status !== 429 ? new UnrecoverableError(why) : new Error(why);
  }
  const tickets = ((await res.json().catch(() => null)) as { data?: Ticket[] } | null)?.data ?? [];
  await forget(tickets.flatMap((t, j) => (t.details?.error === "DeviceNotRegistered" ? [tokens[j]] : [])));
  return tickets.flatMap((t, j): [string, string][] => (t.status === "ok" && t.id ? [[t.id, tokens[j]]] : []));
}

/** Sends in the request, as before the queue: every failure is only logged. */
async function pushNow(userIds: (Types.ObjectId | string)[], message: PushMessage) {
  try {
    const tokens = await phonesOf(userIds);
    for (let i = 0; i < tokens.length; i += PER_CALL) await sendCall(tokens.slice(i, i + PER_CALL), message);
  } catch (error) {
    console.error("[push] sending failed:", error);
  }
}

export const PUSH_HANDLERS = {
  users: async (data: JobData["push"]["users"], job: Job) => {
    // The phones are found once; a retry sends only to those not reached yet.
    const tokens = data.tokens ?? (await phonesOf(data.userIds));
    const tickets = [...(data.tickets ?? [])];
    for (let sent = data.sent ?? 0; sent < tokens.length; sent += PER_CALL) {
      tickets.push(...(await sendCall(tokens.slice(sent, sent + PER_CALL), data.message)));
      await job.updateData({ ...data, tokens, sent: sent + PER_CALL, tickets });
    }
    if (tickets.length) {
      const later = await enqueue("push", "receipts", { tickets }, { delay: RECEIPTS_AFTER_MS, jobId: `receipts-${job.id}` });
      if (!later.queued) console.warn(`[push] receipts for ${job.id} won't be read: ${later.reason}`);
    }
    return { phones: tokens.length, accepted: tickets.length };
  },

  receipts: async (data: JobData["push"]["receipts"]) => {
    const phone = new Map(data.tickets);
    const problems: Record<string, number> = {};
    for (let i = 0; i < data.tickets.length; i += RECEIPTS_PER_CALL) {
      const res = await fetch(EXPO_RECEIPTS_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ ids: data.tickets.slice(i, i + RECEIPTS_PER_CALL).map(([id]) => id) }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Expo answered ${res.status}`);
      const receipts = ((await res.json().catch(() => null)) as { data?: Record<string, Ticket> } | null)?.data ?? {};
      const gone: string[] = [];
      for (const [id, receipt] of Object.entries(receipts)) {
        if (receipt.status !== "error") continue;
        const error = receipt.details?.error ?? "unknown";
        problems[error] = (problems[error] ?? 0) + 1;
        if (error === "DeviceNotRegistered" && phone.has(id)) gone.push(phone.get(id)!);
      }
      await forget(gone);
    }
    // DeviceNotRegistered is routine (the app was removed); anything else (e.g. MessageRateExceeded, InvalidCredentials) is worth a look.
    const { DeviceNotRegistered: removed = 0, ...other } = problems;
    if (Object.keys(other).length) console.warn("[push] Expo receipts reported:", other);
    return { checked: data.tickets.length, removed, other };
  },
};

/** Like pushToUsers, but at most once per key (until the log entry expires). */
export async function pushOnce(key: string, userIds: (Types.ObjectId | string)[], message: PushMessage) {
  try {
    await NotificationLog.create({ key, sentAt: new Date() });
  } catch {
    return; // Already sent for this key.
  }
  await pushToUsers(userIds, message);
}

/** Everyone of the tuition in these batches (or all batches), by role. */
export async function membersOf(tuitionId: string, batchIds: (Types.ObjectId | string)[] | "all", roles: ("teacher" | "student")[]) {
  const or: Record<string, unknown>[] = [];
  if (roles.includes("student")) or.push(batchIds === "all" ? { role: "student" } : { role: "student", batchId: { $in: batchIds } });
  if (roles.includes("teacher")) {
    if (batchIds === "all") or.push({ role: "teacher" });
    else {
      const { default: Batch } = await import("@/models/Batch");
      const batches = await Batch.find({ _id: { $in: batchIds } }).select("teachers").lean<{ teachers: { teacherId: Types.ObjectId }[] }[]>();
      or.push({ role: { $in: ["teacher", "tuition"] }, _id: { $in: batches.flatMap((b) => b.teachers.map((t) => t.teacherId)) } });
    }
  }
  if (!or.length) return [];
  const users = await User.find({ tuitionId, $or: or }).select("_id").lean<{ _id: Types.ObjectId }[]>();
  return users.map((u) => u._id);
}
