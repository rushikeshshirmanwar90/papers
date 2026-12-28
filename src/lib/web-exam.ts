import type { NextRequest } from "next/server";
import { reconcileVisibilityLocked } from "@/lib/attempt-visibility";
import { deadlineOf, finalizeLocked } from "@/lib/attempts";
import { testEngagementLater } from "@/lib/engagement/rules";
import { HttpError } from "@/lib/http";
import { withStudentLock } from "@/lib/test-lock";
import TestAttempt, { type AttemptIntegrity, type TestAttemptDoc } from "@/models/TestAttempt";
import type { TestRoomDoc } from "@/models/TestRoom";
import { INTEGRITY_EVENTS, MAX_VIOLATIONS, REPORTABLE_EVENTS, cleanFlags, type IntegrityEvent } from "@shared/integrity";

// The student web exam's server side: browser proctoring signals (see
// src/shared/integrity.ts) and "one tab or device at a time". The phone app
// sends none of this; its attempts are untouched by it.

/** The web exam page's visibility client id, sent with its saves and submit. */
export const EXAM_CLIENT_HEADER = "x-exam-client";

const MAX_EVENTS = 100;
const MAX_ADDRESSES = 20;
/** The same signal again this soon is the same incident (e.g. blur then visibilitychange). */
export const THROTTLE_MS = 1500;
/** Another tab or device counts as open when the test's visibility heartbeat was heard this recently. */
export const OTHER_SESSION_MS = 30_000;

const validTab = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(value);

/** The address the request came from, as the proxy in front of the server reports it (a soft signal only). */
export function clientIp(req: NextRequest) {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (forwarded || req.headers.get("x-real-ip") || "").slice(0, 64);
}

/**
 * Refuses a save or submit from a web exam tab whose visibility lease was taken
 * over by another tab or device (its client id was retired). Requests without
 * the header (the phone app) are unaffected.
 */
export function assertActiveClient(attempt: Pick<TestAttemptDoc, "visibility"> | null, req: NextRequest) {
  const id = req.headers.get(EXAM_CLIENT_HEADER);
  if (id && attempt?.visibility?.retiredClients?.includes(id)) {
    throw new HttpError(409, "This test is open in another tab or on another device.", "session_taken");
  }
}

const revOf = (attempt: TestAttemptDoc) => ((attempt.rev ?? 0) === 0 ? { $in: [0, null] } : attempt.rev);

/**
 * Records one proctoring report from the exam page:
 * - { type: "session", tab }: the page opened (or reloaded) in browser tab `tab`;
 * - { type: <one of REPORTABLE_EVENTS>, detail?, tab? }: something the page blocked or saw.
 * Every report also notes the network address. Reaching MAX_VIOLATIONS violations
 * since the attempt started (or was last resumed) pauses it for a teacher decision,
 * with its answers and remaining time kept, as leaving the app does.
 * Reports about a finished or paused attempt, or from before a resume, change nothing.
 */
export async function recordIntegrity(test: TestRoomDoc, attempt: TestAttemptDoc, req: NextRequest, body: Record<string, unknown>) {
  const type = body.type;
  if (type !== "session" && !(REPORTABLE_EVENTS as readonly unknown[]).includes(type)) throw new HttpError(400, "That isn't a valid event.");
  if (type === "session" && !validTab(body.tab)) throw new HttpError(400, "That isn't a valid event.");
  const detail = typeof body.detail === "string" ? body.detail.slice(0, 200) : "";
  const tab = validTab(body.tab) ? body.tab : "";
  const ip = clientIp(req);

  const out = await withStudentLock(test, attempt.studentId, async (fresh, session) => {
    const read = (await TestAttempt.findById(attempt._id).session(session)) as TestAttemptDoc;
    const current = await reconcileVisibilityLocked(fresh, read, session);
    if (current.submittedAt || current.suspendedAt) return current;
    const now = new Date();
    if (fresh.manuallyEndedAt || deadlineOf(fresh, current) <= now) return finalizeLocked(fresh, current, session, now, !!fresh.manuallyEndedAt);
    const resumeVersion = current.resumeVersion ?? 0;
    // A report sent before a teacher resumed the attempt belongs to the paused session.
    if (body.resumeVersion !== undefined && Number(body.resumeVersion) !== resumeVersion) return current;

    const previous = (current.integrity && typeof (current.integrity as { toObject?: unknown }).toObject === "function"
      ? (current.integrity as unknown as { toObject: () => AttemptIntegrity }).toObject()
      : current.integrity) as AttemptIntegrity | null | undefined;
    const integrity: AttemptIntegrity = {
      flags: cleanFlags(previous?.flags) as Record<string, number>,
      events: [...(previous?.events ?? [])],
      ipAddresses: [...(previous?.ipAddresses ?? [])],
      tab: previous?.tab ?? "",
      tabSeenAt: previous?.tabSeenAt ?? null,
      window: previous?.window && (previous.window.resumeVersion ?? 0) === resumeVersion ? { resumeVersion, violations: previous.window.violations ?? 0 } : { resumeVersion, violations: 0 },
    };
    let changed = false;
    const add = (event: IntegrityEvent, text: string) => {
      integrity.flags[event] = (integrity.flags[event] ?? 0) + 1;
      integrity.events.push({ type: event, at: now, detail: text });
      if (INTEGRITY_EVENTS[event].violation) integrity.window.violations++;
      changed = true;
    };

    if (type === "session") {
      // Another tab or device had the test open and on screen just now: its heartbeat was heard
      // recently, it wasn't away (closing the app or hiding the old tab first is a move, not a second
      // session), and it isn't this tab reloading. A lease still at sequence 0 is the one made when
      // the test started. The page reports this before its own first heartbeat.
      const heard = current.visibility?.lastSeenAt && now.getTime() - current.visibility.lastSeenAt.getTime() < OTHER_SESSION_MS && (current.visibility.sequence ?? 0) > 0 && !current.visibility.interruption;
      if (heard && integrity.tab !== tab) add("multiple_sessions", integrity.tab ? "Opened in a second browser tab or device" : "Opened on the web while the app had it open");
      if (integrity.tab !== tab) changed = true;
      integrity.tab = tab;
      integrity.tabSeenAt = now;
    } else {
      const last = [...integrity.events].reverse().find((e) => e.type === type);
      if (last && now.getTime() - new Date(last.at).getTime() < THROTTLE_MS) return current;
      add(type as IntegrityEvent, detail);
      if (tab && tab === integrity.tab) integrity.tabSeenAt = now;
    }

    if (ip && !integrity.ipAddresses.includes(ip)) {
      if (integrity.ipAddresses.length) add("ip_change", `${integrity.ipAddresses.at(-1)} → ${ip}`);
      integrity.ipAddresses = [...integrity.ipAddresses, ip].slice(-MAX_ADDRESSES);
      changed = true;
    }
    if (!changed) return current;
    integrity.events = integrity.events.slice(-MAX_EVENTS);

    const pause = integrity.window.violations >= MAX_VIOLATIONS;
    const done = (await TestAttempt.findOneAndUpdate(
      { _id: current._id, submittedAt: null, suspendedAt: null, rev: revOf(current) },
      {
        $set: { integrity, ...(pause ? { suspendedAt: now, remainingMs: Math.max(0, deadlineOf(fresh, current).getTime() - now.getTime()), endedReason: "violation" } : {}) },
        $inc: { rev: 1 },
      },
      { returnDocument: "after", session }
    )) as TestAttemptDoc | null;
    if (!done) throw new HttpError(409, "Attempt changed. Try again.");
    return done;
  });
  // A report can finish an attempt whose time ran out: participation XP after the lock (idempotent, never throws).
  if (out.submittedAt && !attempt.submittedAt) await testEngagementLater(out);
  return out;
}
