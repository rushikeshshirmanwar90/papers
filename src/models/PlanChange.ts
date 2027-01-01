import { Schema, model, models, type Document, type Types } from "mongoose";

export const PLAN_CHANGE_KINDS = ["started", "extended", "changed", "ended_early"] as const;
export type PlanChangeKind = (typeof PLAN_CHANGE_KINDS)[number];
export const PAYMENT_METHODS = ["cash", "upi", "bank", "online"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * One change to a tuition's plan, newest last: the plan's history, and the
 * record a payment will be tied to once plans are paid for in the app. Written
 * only by changePlan in lib/plan.ts, never edited.
 */
export interface PlanChangeDoc extends Document {
  tuitionId: Types.ObjectId;
  kind: PlanChangeKind;
  planCode: string;
  planLabel: string;
  fromEndsAt: Date | null;
  toEndsAt: Date;
  /** Who made it: the admin console for now; "payment" when a payment does it. */
  by: { type: "admin" | "system" | "payment"; label: string };
  note: string;
  /** A payment received for it, recorded by hand for now. */
  payment?: { amount: number; currency: "INR"; method: PaymentMethod; reference: string } | null;
  createdAt: Date;
}

const PlanChangeSchema = new Schema<PlanChangeDoc>(
  {
    tuitionId: { type: Schema.Types.ObjectId, ref: "Tuition", required: true },
    kind: { type: String, enum: PLAN_CHANGE_KINDS, required: true },
    planCode: { type: String, required: true },
    planLabel: { type: String, required: true },
    fromEndsAt: { type: Date, default: null },
    toEndsAt: { type: Date, required: true },
    by: {
      type: { type: String, enum: ["admin", "system", "payment"], required: true },
      label: { type: String, default: "" },
    },
    note: { type: String, default: "", trim: true },
    payment: {
      type: new Schema(
        {
          amount: { type: Number, required: true, min: 0 },
          currency: { type: String, enum: ["INR"], default: "INR" },
          method: { type: String, enum: PAYMENT_METHODS, required: true },
          reference: { type: String, default: "", trim: true },
        },
        { _id: false }
      ),
      default: null,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

PlanChangeSchema.index({ tuitionId: 1, createdAt: -1 });

export default models.PlanChange || model<PlanChangeDoc>("PlanChange", PlanChangeSchema);
