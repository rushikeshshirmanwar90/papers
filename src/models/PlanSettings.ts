import { Schema, model, models } from "mongoose";

/** A plan length the admin console offers: a number of days or of calendar months. */
export interface PlanPreset {
  code: string;
  label: string;
  days?: number;
  months?: number;
}

/**
 * The defaults the admin console fills its plan forms with, edited on its
 * Plan settings page (one document, _id "default"). A missing document means
 * the built-in defaults in lib/plan.ts. A tuition keeps its own copy of the
 * numbers, so changing these never moves any tuition's dates.
 */
export interface PlanSettingsDoc {
  _id: string;
  graceDays: number;
  reminderDays: number[];
  presets: PlanPreset[];
  /** The preset a new registration starts on (the free trial, by default). */
  defaultPreset: string;
  updatedAt: Date;
}

const PlanSettingsSchema = new Schema<PlanSettingsDoc>(
  {
    _id: { type: String, required: true },
    graceDays: { type: Number, required: true },
    reminderDays: { type: [Number], default: [] },
    presets: {
      type: [
        new Schema<PlanPreset>(
          { code: { type: String, required: true }, label: { type: String, required: true }, days: Number, months: Number },
          { _id: false }
        ),
      ],
      default: [],
    },
    defaultPreset: { type: String, required: true },
  },
  { timestamps: { createdAt: false, updatedAt: true }, versionKey: false }
);

export default models.PlanSettings || model<PlanSettingsDoc>("PlanSettings", PlanSettingsSchema, "plansettings");
