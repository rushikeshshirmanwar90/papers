import { Schema, model, models, type Document } from "mongoose";
import { PROGRAMS, type Program } from "@/lib/school";

/**
 * How long the tuition may use the app (docs/tuition-plans/PLAN.md). Missing on
 * tuitions registered before plans: they have no end date. Written only by
 * changePlan in lib/plan.ts; the state (active, ending soon, grace, expired) is
 * worked out from the dates, never stored.
 */
export interface TuitionPlan {
  /** A preset's code from the plan settings, or "custom". */
  code: string;
  /** The preset's name when it was chosen, so renaming a preset later doesn't change it. */
  label: string;
  /** Start of the Valid from day, India time. */
  startsAt: Date;
  /** Start of the day after Valid till, India time: access ends at this instant (then the grace period). */
  endsAt: Date;
  graceDays: number;
  /** Days before Valid till on which the owner is reminded. */
  reminderDays: number[];
  /** Reminders already sent, as "<kind>:<valid till day>", so each goes once per end date. */
  remindersSent: string[];
}

export const EXPECTED_STUDENTS = ["1-50", "51-200", "201-500", "500+"] as const;
export const EXPECTED_TEACHERS = ["1-5", "6-20", "20+"] as const;
export const TUITION_SOURCES = ["referral", "visit", "ads", "social", "other"] as const;

/** A tuition class: the account that owns its teachers, students and batches. */
export interface TuitionDoc extends Document {
  name: string;
  /** The street line; city, state and PIN are their own fields. */
  address: string;
  phone: string;
  email: string;
  active: boolean;
  plan?: TuitionPlan | null;
  city?: string;
  state?: string;
  pincode?: string;
  website?: string;
  /** For GST invoices once plans are paid for. */
  gstin?: string;
  /** What it teaches. */
  programs?: Program[];
  expectedStudents?: (typeof EXPECTED_STUDENTS)[number];
  expectedTeachers?: (typeof EXPECTED_TEACHERS)[number];
  /** How it found us. */
  source?: (typeof TUITION_SOURCES)[number];
  /** The admin console's own notes; never shown in the app. */
  notes?: string;
  /**
   * Student engagement (XP, goals, streaks). Missing on older tuitions: treat as on.
   * rulesVersion 2 switches the tuition to XP and levels v2 (lib/engagement/config.ts); missing = 1.
   * leagues false hides the weekly leaderboards (they are on by default).
   */
  engagement?: { enabled: boolean; rulesVersion?: number; leagues?: boolean };
  createdAt: Date;
  updatedAt: Date;
}

const PlanSchema = new Schema<TuitionPlan>(
  {
    code: { type: String, required: true },
    label: { type: String, required: true },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    graceDays: { type: Number, default: 0 },
    reminderDays: { type: [Number], default: [] },
    remindersSent: { type: [String], default: [] },
  },
  { _id: false }
);

const TuitionSchema = new Schema<TuitionDoc>(
  {
    name: { type: String, required: true, trim: true },
    address: { type: String, default: "", trim: true },
    phone: { type: String, default: "", trim: true },
    email: { type: String, default: "", trim: true, lowercase: true },
    active: { type: Boolean, default: true },
    plan: { type: PlanSchema, default: undefined },
    city: { type: String, trim: true },
    state: { type: String, trim: true },
    pincode: { type: String, trim: true },
    website: { type: String, trim: true },
    gstin: { type: String, trim: true, uppercase: true },
    programs: { type: [{ type: String, enum: PROGRAMS }], default: undefined },
    expectedStudents: { type: String, enum: EXPECTED_STUDENTS },
    expectedTeachers: { type: String, enum: EXPECTED_TEACHERS },
    source: { type: String, enum: TUITION_SOURCES },
    notes: { type: String, trim: true },
    engagement: { enabled: { type: Boolean, default: true }, rulesVersion: { type: Number, enum: [1, 2], default: undefined }, leagues: { type: Boolean, default: undefined } },
  },
  { timestamps: true }
);

// Tuition list ordered by creation date; name search uses a collation index.
TuitionSchema.index({ createdAt: -1 });
TuitionSchema.index({ name: 1 });
TuitionSchema.index({ active: 1 });
// The console's "ends in 7 days / expired" filters and the daily reminders.
TuitionSchema.index({ "plan.endsAt": 1 });

export default models.Tuition || model<TuitionDoc>("Tuition", TuitionSchema);
