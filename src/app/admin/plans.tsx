"use client";

import { useState } from "react";
import { addDays, dayOf, endDayFor, isDay, type PlanLength, type PlanView } from "@/lib/plan-state";
import { Badge, Field, Select } from "./ui";

// The console's plan pieces (docs/tuition-plans/PLAN.md): the state badge,
// and the plan length fields the Register and Extend forms share. The
// preview uses the server's own date rules (lib/plan-state), so what it
// shows is what gets saved.

export type { PlanView };

export interface PlanPreset {
  code: string;
  label: string;
  days?: number;
  months?: number;
}

export interface PlanSettings {
  graceDays: number;
  reminderDays: number[];
  presets: PlanPreset[];
  defaultPreset: string;
}

/** "31 Dec 2027". */
export const formatDay = (day: string | null | undefined) =>
  day ? new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";

export const presetLength = (p: PlanPreset) => (p.days ? `${p.days} day${p.days === 1 ? "" : "s"}` : `${p.months} month${p.months === 1 ? "" : "s"}`);

/** The plan's state as a small label, coloured by how urgent it is. */
export function PlanBadge({ plan }: { plan: Pick<PlanView, "state" | "stateLabel" | "daysLeft"> }) {
  const tone = plan.state === "expired" || plan.state === "grace" || plan.state === "suspended" ? "fail" : plan.state === "ending_soon" ? "pink" : "plain";
  const text = plan.state === "ending_soon" && plan.daysLeft !== null ? `Ends in ${plan.daysLeft} day${plan.daysLeft === 1 ? "" : "s"}` : plan.stateLabel;
  return <Badge tone={tone}>{text}</Badge>;
}

/** "Yearly · valid till 31 Dec 2027", or "No end date". */
export function planSummary(plan: PlanView) {
  if (!plan.validTill) return "No end date";
  return `${plan.label} · valid till ${formatDay(plan.validTill)}`;
}

// ─── The plan length fields ───────────────────────────────────────────────

type LengthMode = "preset" | "days" | "months" | "date";

export interface PlanForm {
  preset: string;
  mode: LengthMode;
  days: string;
  months: string;
  validTill: string;
  startDay: string;
  graceDays: string;
  reminderDays: string;
}

/** A form filled with the settings' defaults, starting today. */
export function planForm(settings: PlanSettings, preset = settings.defaultPreset): PlanForm {
  const p = settings.presets.find((x) => x.code === preset) ?? settings.presets[0];
  return {
    preset: p?.code ?? "custom",
    mode: "preset",
    days: p?.days ? String(p.days) : "",
    months: p?.months ? String(p.months) : "",
    validTill: "",
    startDay: dayOf(Date.now()),
    graceDays: String(settings.graceDays),
    reminderDays: settings.reminderDays.join(", "),
  };
}

const lengthOf = (form: PlanForm, settings: PlanSettings): PlanLength | null => {
  const preset = settings.presets.find((p) => p.code === form.preset);
  if (form.mode === "preset") return preset ? (preset.days ? { days: preset.days } : { months: preset.months! }) : null;
  if (form.mode === "days") return Number(form.days) >= 1 ? { days: Math.floor(Number(form.days)) } : null;
  if (form.mode === "months") return Number(form.months) >= 1 ? { months: Math.floor(Number(form.months)) } : null;
  return isDay(form.validTill) ? { validTill: form.validTill } : null;
};

/**
 * The request body's plan part (lib/plan.ts readPlanChange). Grace and
 * reminder days are sent only when changed from `defaults`, so an extension
 * keeps the tuition's own unless the admin changes them.
 */
export function planBody(form: PlanForm, settings: PlanSettings, defaults: { graceDays: number; reminderDays: number[] }, withStart: boolean) {
  const reminders = form.reminderDays.split(/[\s,]+/).filter(Boolean).map(Number);
  const sameReminders = reminders.length === defaults.reminderDays.length && reminders.every((d, i) => d === [...defaults.reminderDays].sort((a, b) => b - a)[i]);
  return {
    preset: form.preset,
    ...(form.mode === "days" ? { days: form.days } : form.mode === "months" ? { months: form.months } : form.mode === "date" ? { validTill: form.validTill } : {}),
    ...(withStart && form.startDay !== dayOf(Date.now()) ? { startDay: form.startDay } : {}),
    ...(Number(form.graceDays) !== defaults.graceDays ? { graceDays: form.graceDays } : {}),
    ...(!sameReminders ? { reminderDays: reminders } : {}),
  };
}

/** What Valid till will be, as the server works it out; null when the form isn't complete. */
export function previewValidTill(form: PlanForm, settings: PlanSettings, from: string) {
  const length = lengthOf(form, settings);
  if (!length) return null;
  return addDays(endDayFor(from, length), -1);
}

/**
 * Choosing a plan: a preset from the Plan settings (filled with its length),
 * or a length of its own in days, months or up to a date, and under "More",
 * when it starts and its grace and reminder days.
 */
export function PlanFields({
  form,
  onChange,
  settings,
  from,
  withStart,
}: {
  form: PlanForm;
  onChange: (form: PlanForm) => void;
  settings: PlanSettings;
  /** The day the plan's length counts from (Valid from, or the day after the current Valid till). */
  from: string;
  withStart: boolean;
}) {
  const [more, setMore] = useState(false);
  const set = <K extends keyof PlanForm>(key: K) => (value: PlanForm[K]) => onChange({ ...form, [key]: value });
  const validTill = previewValidTill(form, settings, withStart ? form.startDay : from);
  const preset = settings.presets.find((p) => p.code === form.preset);

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Plan"
          value={form.preset}
          onChange={(code) => {
            const p = settings.presets.find((x) => x.code === code);
            onChange({ ...form, preset: code, mode: code === "custom" ? (form.mode === "preset" ? "months" : form.mode) : form.mode, days: p?.days ? String(p.days) : form.days, months: p?.months ? String(p.months) : form.months });
          }}
          options={[...settings.presets.map((p) => ({ value: p.code, label: `${p.label} (${presetLength(p)})` })), { value: "custom", label: "Custom" }]}
        />
        <Select<LengthMode>
          label="Length"
          value={form.mode}
          onChange={set("mode")}
          options={[
            ...(preset ? [{ value: "preset" as const, label: `As the plan: ${presetLength(preset)}` }] : []),
            { value: "days", label: "A number of days" },
            { value: "months", label: "A number of months" },
            { value: "date", label: "Up to a date" },
          ]}
        />
      </div>
      {form.mode === "days" ? <Field label="Days" type="number" value={form.days} onChange={set("days")} /> : null}
      {form.mode === "months" ? <Field label="Months" type="number" value={form.months} onChange={set("months")} hint="Calendar months: 1 month from 15 Jan runs to 14 Feb." /> : null}
      {form.mode === "date" ? <Field label="Valid till" type="date" value={form.validTill} onChange={set("validTill")} hint="The last day the app works." /> : null}

      <p className="rounded-lg bg-omr-paper px-3 py-2 text-[15px]" aria-live="polite">
        {validTill ? (
          <>
            Valid {withStart ? `from ${formatDay(form.startDay)} ` : ""}till <strong>{formatDay(validTill)}</strong>
            {Number(form.graceDays) > 0 ? `, then ${form.graceDays} day${form.graceDays === "1" ? "" : "s"} of grace` : ""}.
          </>
        ) : (
          <span className="text-omr-lead">Choose the plan&apos;s length to see its end date.</span>
        )}
      </p>

      <button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more} className="text-sm font-semibold text-omr-pink hover:text-omr-pink-dark">
        {more ? "Fewer options" : withStart ? "Start date, grace and reminders" : "Grace and reminders"}
      </button>
      {more ? (
        <div className="grid gap-3 sm:grid-cols-3">
          {withStart ? <Field label="Valid from" type="date" value={form.startDay} onChange={set("startDay")} /> : null}
          <Field label="Grace days" type="number" value={form.graceDays} onChange={set("graceDays")} hint="After Valid till, everything still works this many days. 0 stops it at once." />
          <Field label="Reminder days" value={form.reminderDays} onChange={set("reminderDays")} hint="Days before Valid till to remind the owner, e.g. 7, 1." />
        </div>
      ) : null}
    </div>
  );
}

// ─── A payment received (recorded by hand for now) ────────────────────────

export interface PaymentForm {
  amount: string;
  method: "upi" | "bank" | "cash" | "online";
  reference: string;
}

export const emptyPayment = (): PaymentForm => ({ amount: "", method: "upi", reference: "" });

export const paymentBody = (p: PaymentForm) => (p.amount.trim() ? { amount: p.amount.trim(), method: p.method, reference: p.reference } : undefined);

export function PaymentFields({ value, onChange }: { value: PaymentForm; onChange: (p: PaymentForm) => void }) {
  const set = <K extends keyof PaymentForm>(key: K) => (v: PaymentForm[K]) => onChange({ ...value, [key]: v });
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">Payment received (optional)</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Amount (₹)" type="number" value={value.amount} onChange={set("amount")} />
        <Select<PaymentForm["method"]>
          label="Paid by"
          value={value.method}
          onChange={set("method")}
          options={[
            { value: "upi", label: "UPI" },
            { value: "bank", label: "Bank transfer" },
            { value: "cash", label: "Cash" },
            { value: "online", label: "Online" },
          ]}
        />
        <Field label="Reference" value={value.reference} onChange={set("reference")} hint="e.g. the UPI or UTR number" />
      </div>
    </fieldset>
  );
}
