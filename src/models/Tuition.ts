import { Schema, model, models, type Document } from "mongoose";

/** A tuition class: the account that owns its teachers, students and batches. */
export interface TuitionDoc extends Document {
  name: string;
  address: string;
  phone: string;
  email: string;
  active: boolean;
  /**
   * Student engagement (XP, goals, streaks). Missing on older tuitions: treat as on.
   * rulesVersion 2 switches the tuition to XP and levels v2 (lib/engagement/config.ts); missing = 1.
   * leagues false hides the weekly leaderboards (they are on by default).
   */
  engagement?: { enabled: boolean; rulesVersion?: number; leagues?: boolean };
  createdAt: Date;
  updatedAt: Date;
}

const TuitionSchema = new Schema<TuitionDoc>(
  {
    name: { type: String, required: true, trim: true },
    address: { type: String, default: "", trim: true },
    phone: { type: String, default: "", trim: true },
    email: { type: String, default: "", trim: true, lowercase: true },
    active: { type: Boolean, default: true },
    engagement: { enabled: { type: Boolean, default: true }, rulesVersion: { type: Number, enum: [1, 2], default: undefined }, leagues: { type: Boolean, default: undefined } },
  },
  { timestamps: true }
);

// Tuition list ordered by creation date; name search uses a collation index.
TuitionSchema.index({ createdAt: -1 });
TuitionSchema.index({ name: 1 });
TuitionSchema.index({ active: 1 });

export default models.Tuition || model<TuitionDoc>("Tuition", TuitionSchema);
