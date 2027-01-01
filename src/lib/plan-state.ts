import type { TuitionPlan } from "@/models/Tuition";

// A tuition's plan, worked out from its dates (docs/tuition-plans/PLAN.md).
// No database here: lib/plan.ts changes plans, session-cache.ts caches what
// the checks on every request need (TuitionAccess).
//
// Days are India days (Asia/Kolkata, UTC+5:30, no daylight saving), written
// "YYYY-MM-DD". A plan stores instants: startsAt is the start of its first
// day, endsAt the start of the day after its last one (Valid till), so "has
// it ended" is one comparison.

export type Day = string;

const IST_OFFSET_MS = 330 * 60_000;
export const DAY_MS = 86_400_000;

const utcMidnight = (day: Day) => Date.parse(`${day}T00:00:00Z`);

/** The India day an instant falls on. */
export const dayOf = (instant: Date | number): Day => new Date(+instant + IST_OFFSET_MS).toISOString().slice(0, 10);

/** The instant an India day starts. */
export const startOfDay = (day: Day): Date => new Date(utcMidnight(day) - IST_OFFSET_MS);

export const addDays = (day: Day, n: number): Day => new Date(utcMidnight(day) + n * DAY_MS).toISOString().slice(0, 10);

/** The same day of the month n months on; a day the month doesn't have becomes its last (31 Jan + 1 month = 28 Feb). */
export function addMonths(day: Day, n: number): Day {
  const [y, m, d] = day.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

export const daysBetween = (from: Day, to: Day) => Math.round((utcMidnight(to) - utcMidnight(from)) / DAY_MS);

/** Whether the value is a real "YYYY-MM-DD" day (not 2027-02-30). */
export const isDay = (value: unknown): value is Day =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(utcMidnight(value)) && addDays(value, 0) === value;

/** How long a plan runs: days, calendar months, or up to a chosen Valid till day. */
export type PlanLength = { days: number } | { months: number } | { validTill: Day };

/** The day after the last day of a plan starting on `start`. */
export function endDayFor(start: Day, length: PlanLength): Day {
  if ("validTill" in length) return addDays(length.validTill, 1);
  if ("months" in length) return addMonths(start, length.months);
  return addDays(start, length.days);
}

export const PLAN_STATES = ["active", "ending_soon", "grace", "expired", "no_plan", "suspended"] as const;
export type PlanState = (typeof PLAN_STATES)[number];

/** Shown to the owner and in the admin console. */
export const PLAN_STATE_LABELS: Record<PlanState, string> = {
  active: "Active",
  ending_soon: "Ends soon",
  grace: "Expired: grace period",
  expired: "Expired",
  no_plan: "No end date",
  suspended: "Suspended",
};

/** Without reminder days, a plan "ends soon" in its last week. */
const ENDING_SOON_DAYS = 7;

export interface PlanView {
  state: PlanState;
  stateLabel: string;
  code: string | null;
  label: string | null;
  validFrom: Day | null;
  /** The last day the app works before any grace period. */
  validTill: Day | null;
  /** Days left including today, until Valid till; 0 once it has passed. */
  daysLeft: number | null;
  graceDays: number;
  /** The last day of the grace period; null without one. */
  graceEndsOn: Day | null;
  reminderDays: number[];
}

/** Where a tuition's plan stands at `now`. */
export function planView(tuition: { active: boolean; plan?: TuitionPlan | null }, now: Date | number = Date.now()): PlanView {
  const plan = tuition.plan ?? null;
  const base = { code: null, label: null, validFrom: null, validTill: null, daysLeft: null, graceDays: 0, graceEndsOn: null, reminderDays: [] };
  if (!plan) {
    const state = tuition.active ? "no_plan" : "suspended";
    return { ...base, state, stateLabel: PLAN_STATE_LABELS[state] };
  }
  const today = dayOf(now);
  const endDay = dayOf(plan.endsAt);
  const graceDays = plan.graceDays ?? 0;
  const reminderDays = plan.reminderDays ?? [];
  const daysLeft = Math.max(0, daysBetween(today, endDay));
  const soon = reminderDays.length ? Math.max(...reminderDays) : ENDING_SOON_DAYS;
  const state: PlanState = !tuition.active
    ? "suspended"
    : +now >= +plan.endsAt + graceDays * DAY_MS
      ? "expired"
      : +now >= +plan.endsAt
        ? "grace"
        : daysLeft <= soon
          ? "ending_soon"
          : "active";
  return {
    state,
    stateLabel: PLAN_STATE_LABELS[state],
    code: plan.code,
    label: plan.label,
    validFrom: dayOf(plan.startsAt),
    validTill: addDays(endDay, -1),
    daysLeft,
    graceDays,
    graceEndsOn: graceDays > 0 ? addDays(endDay, graceDays - 1) : null,
    reminderDays,
  };
}

/**
 * What the checks on every request need to know about a tuition, small enough
 * to cache as JSON. `cutoff` is when access ends (end of the grace period), in
 * ms; it is compared at request time, so a cached value goes stale only when
 * the tuition is changed, and every writer forgets it then.
 */
export interface TuitionAccess {
  name: string;
  active: boolean;
  cutoff: number | null;
}

export const accessOf = (tuition: { name: string; active: boolean; plan?: TuitionPlan | null }): TuitionAccess => ({
  name: tuition.name,
  active: tuition.active,
  cutoff: tuition.plan ? +tuition.plan.endsAt + (tuition.plan.graceDays ?? 0) * DAY_MS : null,
});

export const accessExpired = (access: TuitionAccess, now: number = Date.now()) => access.cutoff !== null && now >= access.cutoff;
