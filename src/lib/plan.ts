import type { Types } from "mongoose";
import { badRequest, notFound } from "@/lib/http";
import { addDays, dayOf, endDayFor, isDay, planView, startOfDay, type Day, type PlanLength, type PlanView } from "@/lib/plan-state";
import { forgetTuition } from "@/lib/session-cache";
import PlanChange, { PAYMENT_METHODS, type PaymentMethod, type PlanChangeDoc, type PlanChangeKind } from "@/models/PlanChange";
import PlanSettings, { type PlanPreset } from "@/models/PlanSettings";
import Tuition, { type TuitionDoc, type TuitionPlan } from "@/models/Tuition";

// Changing a tuition's plan, and the defaults the admin console offers
// (docs/tuition-plans/PLAN.md). Every change goes through changePlan, which
// also records it in planchanges: the admin console now, a payment later.

// ---- Plan settings: the defaults, editable on the admin console's Plan settings page

export interface PlanSettingsView {
  graceDays: number;
  reminderDays: number[];
  presets: PlanPreset[];
  defaultPreset: string;
}

/** Used until the admin saves their own. */
export const DEFAULT_PLAN_SETTINGS: PlanSettingsView = {
  graceDays: 3,
  reminderDays: [7, 1],
  presets: [
    { code: "trial", label: "Free trial", days: 14 },
    { code: "monthly", label: "Monthly", months: 1 },
    { code: "quarterly", label: "Quarterly", months: 3 },
    { code: "half_yearly", label: "Half-yearly", months: 6 },
    { code: "yearly", label: "Yearly", months: 12 },
  ],
  defaultPreset: "trial",
};

/** A plan with a length of its own, not one of the presets. */
export const CUSTOM_PLAN = { code: "custom", label: "Custom" } as const;

const SETTINGS_ID = "default";
const MAX_GRACE_DAYS = 60;
const MAX_REMINDER_DAY = 90;
const MAX_REMINDERS = 5;
const MAX_PRESETS = 12;
const MAX_DAYS = 3650;
const MAX_MONTHS = 60;

export async function planSettings(): Promise<PlanSettingsView> {
  const saved = await PlanSettings.findById(SETTINGS_ID).lean<PlanSettingsView>();
  if (!saved) return DEFAULT_PLAN_SETTINGS;
  return {
    graceDays: saved.graceDays,
    reminderDays: saved.reminderDays,
    presets: saved.presets.map(({ code, label, days, months }) => ({ code, label, ...(days ? { days } : { months }) })),
    defaultPreset: saved.defaultPreset,
  };
}

function wholeNumber(value: unknown, label: string, min: number, max: number) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) throw badRequest(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
}

const graceDaysOf = (value: unknown) => wholeNumber(value, "Grace days", 0, MAX_GRACE_DAYS);

/** Days before Valid till to send reminders on: distinct, largest first. */
function reminderDaysOf(value: unknown) {
  if (!Array.isArray(value)) throw badRequest("Reminder days must be a list of numbers.");
  if (value.length > MAX_REMINDERS) throw badRequest(`At most ${MAX_REMINDERS} reminders.`);
  const days = value.map((d) => wholeNumber(d, "A reminder day", 0, MAX_REMINDER_DAY));
  return [...new Set(days)].sort((a, b) => b - a);
}

/** A length in days or months: exactly one of them. */
function lengthOf(body: Record<string, unknown>, label: string): { days: number } | { months: number } | null {
  const hasDays = body.days !== undefined && body.days !== null && body.days !== "";
  const hasMonths = body.months !== undefined && body.months !== null && body.months !== "";
  if (hasDays && hasMonths) throw badRequest(`Give ${label} a number of days or of months, not both.`);
  if (hasDays) return { days: wholeNumber(body.days, `${label}'s days`, 1, MAX_DAYS) };
  if (hasMonths) return { months: wholeNumber(body.months, `${label}'s months`, 1, MAX_MONTHS) };
  return null;
}

/** Checks the Plan settings form: { graceDays, reminderDays, presets: [{ code, label, days | months }], defaultPreset }. */
export function readPlanSettings(body: Record<string, unknown>): PlanSettingsView {
  if (!Array.isArray(body.presets) || !body.presets.length) throw badRequest("Keep at least one plan.");
  if (body.presets.length > MAX_PRESETS) throw badRequest(`At most ${MAX_PRESETS} plans.`);
  const presets = body.presets.map((raw, i): PlanPreset => {
    const p = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const label = typeof p.label === "string" ? p.label.trim() : "";
    if (!label || label.length > 40) throw badRequest(`Plan ${i + 1} needs a name (at most 40 characters).`);
    const code = typeof p.code === "string" && p.code.trim() ? p.code.trim().toLowerCase() : label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    if (!/^[a-z0-9_-]{1,30}$/.test(code) || code === CUSTOM_PLAN.code) throw badRequest(`"${label}" needs a different code.`);
    const length = lengthOf(p, `"${label}"`);
    if (!length) throw badRequest(`Give "${label}" a number of days or of months.`);
    return { code, label, ...length };
  });
  const codes = presets.map((p) => p.code);
  if (new Set(codes).size !== codes.length) throw badRequest("Two plans have the same code.");
  const defaultPreset = typeof body.defaultPreset === "string" && codes.includes(body.defaultPreset) ? body.defaultPreset : null;
  if (!defaultPreset) throw badRequest("Choose which plan new registrations start on.");
  return { graceDays: graceDaysOf(body.graceDays), reminderDays: reminderDaysOf(body.reminderDays ?? []), presets, defaultPreset };
}

export async function savePlanSettings(settings: PlanSettingsView) {
  await PlanSettings.updateOne({ _id: SETTINGS_ID }, { $set: settings }, { upsert: true });
  return planSettings();
}

// ---- Changing a tuition's plan

/**
 * - start:   a new plan from `startDay` (default today): registering, or a tuition that had none.
 * - extend:  more time, from the day after Valid till, or from today if that has passed.
 * - set_end: moves Valid till to a chosen day (a correction); a note is required.
 * - end_now: access ends today, with no grace period; a note is required.
 */
export type PlanAction =
  | { action: "start"; preset: PlanPreset | null; length: PlanLength; startDay?: Day; graceDays?: number; reminderDays?: number[] }
  | { action: "extend"; preset: PlanPreset | null; length: PlanLength; graceDays?: number; reminderDays?: number[] }
  | { action: "set_end"; validTill: Day; graceDays?: number; reminderDays?: number[] }
  | { action: "end_now" };

export interface PlanPayment {
  amount: number;
  currency: "INR";
  method: PaymentMethod;
  reference: string;
}

export interface PlanChangeInput {
  change: PlanAction;
  note?: string;
  payment?: PlanPayment | null;
  by: PlanChangeDoc["by"];
}

/**
 * Reads a plan change from a form: { action, preset?, days? | months? | validTill?,
 * startDay?, graceDays?, reminderDays?, note?, payment? }. A preset gives the plan
 * its name and, unless days, months or validTill are given, its length, so the
 * admin can give a "Free trial" 20 days instead of 14.
 */
export function readPlanChange(body: Record<string, unknown>, settings: PlanSettingsView, allowed: readonly PlanAction["action"][]) {
  const action = body.action as PlanAction["action"];
  if (!allowed.includes(action)) throw badRequest("Choose what to do with the plan.");
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  const payment = readPayment(body.payment);
  const overrides = {
    ...(body.graceDays !== undefined && body.graceDays !== "" ? { graceDays: graceDaysOf(body.graceDays) } : {}),
    ...(body.reminderDays !== undefined ? { reminderDays: reminderDaysOf(body.reminderDays) } : {}),
  };
  const dayField = (field: string, label: string) => {
    if (!isDay(body[field])) throw badRequest(`Choose ${label}.`);
    return body[field] as Day;
  };

  let change: PlanAction;
  if (action === "end_now") {
    if (!note) throw badRequest("Write why the plan is being ended.");
    change = { action };
  } else if (action === "set_end") {
    if (!note) throw badRequest("Write why the end date is being changed.");
    change = { action, validTill: dayField("validTill", "the new Valid till date"), ...overrides };
  } else {
    const preset = typeof body.preset === "string" && body.preset && body.preset !== CUSTOM_PLAN.code ? settings.presets.find((p) => p.code === body.preset) ?? null : null;
    if (typeof body.preset === "string" && body.preset && body.preset !== CUSTOM_PLAN.code && !preset) throw badRequest("That plan isn't offered any more. Choose another.");
    const given = body.validTill ? { validTill: dayField("validTill", "the Valid till date") } : lengthOf(body, "the plan");
    const length: PlanLength | null = given ?? (preset ? ("days" in preset && preset.days ? { days: preset.days } : { months: preset.months! }) : null);
    if (!length) throw badRequest("Choose a plan, or give its length.");
    change = action === "start"
      ? { action, preset, length, ...(body.startDay ? { startDay: dayField("startDay", "the Valid from date") } : {}), ...overrides }
      : { action, preset, length, ...overrides };
  }
  return { change, note, payment };
}

function readPayment(raw: unknown): PlanPayment | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const p = (typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (p.amount === undefined || p.amount === null || p.amount === "") return null;
  const amount = typeof p.amount === "string" ? Number(p.amount) : p.amount;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > 10_000_000) throw badRequest("Enter the amount received in rupees.");
  if (typeof p.method !== "string" || !(PAYMENT_METHODS as readonly string[]).includes(p.method)) throw badRequest("Choose how it was paid.");
  const reference = typeof p.reference === "string" ? p.reference.trim().slice(0, 100) : "";
  return { amount: Math.round(amount * 100) / 100, currency: "INR", method: p.method as PaymentMethod, reference };
}

/** The plan after a change, and the history row's kind. Pure: `now` decides what "today" is. */
export function nextPlan(current: TuitionPlan | null, change: PlanAction, settings: PlanSettingsView, now: Date | number = Date.now()): { plan: TuitionPlan; kind: PlanChangeKind } {
  const today = dayOf(now);
  const keep = {
    graceDays: current?.graceDays ?? settings.graceDays,
    reminderDays: current?.reminderDays ?? settings.reminderDays,
  };
  const named = (preset: PlanPreset | null) => (preset ? { code: preset.code, label: preset.label } : CUSTOM_PLAN);
  const build = (code: string, label: string, startDay: Day, endDay: Day, extra: { graceDays?: number; reminderDays?: number[] }): TuitionPlan => ({
    code,
    label,
    startsAt: startOfDay(startDay),
    endsAt: startOfDay(endDay),
    graceDays: extra.graceDays ?? keep.graceDays,
    reminderDays: extra.reminderDays ?? keep.reminderDays,
    remindersSent: [],
  });

  switch (change.action) {
    case "start": {
      const start = change.startDay ?? today;
      const end = endDayFor(start, change.length);
      if (end <= start) throw badRequest("Valid till can't be before Valid from.");
      if (end <= today) throw badRequest("This plan would already be over. Choose a later Valid till date.");
      const { code, label } = named(change.preset);
      // A new plan takes the settings' defaults unless the form changed them, not the old plan's.
      return { kind: "started", plan: build(code, label, start, end, { graceDays: change.graceDays ?? settings.graceDays, reminderDays: change.reminderDays ?? settings.reminderDays }) };
    }
    case "extend": {
      const currentEnd = current ? dayOf(current.endsAt) : null;
      // Renewing early adds to what's left; renewing late starts today (the days spent expired aren't counted).
      const from = currentEnd && currentEnd > today ? currentEnd : today;
      const end = endDayFor(from, change.length);
      if (end <= from) throw badRequest(`Choose a Valid till date after ${addDays(from, -1)}.`);
      const { code, label } = named(change.preset);
      const start = current && from === currentEnd ? dayOf(current.startsAt) : from;
      return { kind: current ? "extended" : "started", plan: build(code, label, start, end, change) };
    }
    case "set_end": {
      const start = current ? dayOf(current.startsAt) : today;
      const end = addDays(change.validTill, 1);
      if (end <= start) throw badRequest("Valid till can't be before Valid from.");
      return { kind: current ? "changed" : "started", plan: build(current?.code ?? CUSTOM_PLAN.code, current?.label ?? CUSTOM_PLAN.label, start, end, change) };
    }
    case "end_now": {
      const start = current ? dayOf(current.startsAt) : today;
      return { kind: "ended_early", plan: build(current?.code ?? CUSTOM_PLAN.code, current?.label ?? CUSTOM_PLAN.label, start < today ? start : today, today, { graceDays: 0 }) };
    }
  }
}

/** Changes a tuition's plan and records it. Takes effect on the next request (the access cache is forgotten). */
export async function changePlan(tuitionId: Types.ObjectId | string, input: PlanChangeInput, now: Date | number = Date.now()): Promise<PlanView> {
  const tuition = (await Tuition.findById(tuitionId).select("name active plan")) as TuitionDoc | null;
  if (!tuition) throw notFound("This tuition");
  const current = tuition.plan ?? null;
  const { plan, kind } = nextPlan(current, input.change, await planSettings(), now);
  // A new end date starts its reminders over; the same one keeps what was sent.
  if (current && +current.endsAt === +plan.endsAt) plan.remindersSent = current.remindersSent ?? [];

  await Tuition.updateOne({ _id: tuition._id }, { $set: { plan } });
  await PlanChange.create({
    tuitionId: tuition._id,
    kind,
    planCode: plan.code,
    planLabel: plan.label,
    fromEndsAt: current?.endsAt ?? null,
    toEndsAt: plan.endsAt,
    by: input.by,
    note: input.note ?? "",
    payment: input.payment ?? null,
  });
  await forgetTuition(tuition._id);
  return planView({ active: tuition.active, plan }, now);
}

/** A tuition's plan changes, newest first, as the admin console shows them. */
export async function planHistory(tuitionId: Types.ObjectId | string, limit = 50) {
  const rows = await PlanChange.find({ tuitionId }).sort({ createdAt: -1 }).limit(limit).lean<PlanChangeDoc[]>();
  return rows.map((r) => ({
    id: String(r._id),
    kind: r.kind,
    plan: r.planLabel,
    fromValidTill: r.fromEndsAt ? addDays(dayOf(r.fromEndsAt), -1) : null,
    toValidTill: addDays(dayOf(r.toEndsAt), -1),
    by: r.by.label || r.by.type,
    note: r.note,
    payment: r.payment ? { amount: r.payment.amount, currency: r.payment.currency, method: r.payment.method, reference: r.payment.reference } : null,
    at: r.createdAt,
  }));
}
