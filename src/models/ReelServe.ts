import { Schema, model, models, type Document, type Types } from "mongoose";

/** Why a reel was picked: a weak topic, a mistake due again, a topic taught in class, a stretch, or a mix. */
export const REEL_KINDS = ["weak", "due", "class", "stretch", "mixed"] as const;
export type ReelKind = (typeof REEL_KINDS)[number];

/**
 * ready: served, not on screen yet · live: on screen, its clock running · paused: set aside
 * (the student left mid-question; the time used is kept) · done: answered, skipped or timed out ·
 * dropped: lost while on screen (the app never said it left), no XP change.
 */
export type ReelStatus = "ready" | "live" | "paused" | "done" | "dropped";
export type ReelOutcome = "right" | "wrong" | "timeout" | "skip";

/**
 * One question shown in Reels, from the moment it's served until it's answered. The server keeps
 * the clock: `usedMs` before the current run, plus the run since `runStartedAt`. Removed 30 days
 * after it was served (`expireAt`).
 */
export interface ReelServeDoc extends Document {
  studentId: Types.ObjectId;
  tuitionId: Types.ObjectId;
  questionId: Types.ObjectId;
  /** School subject (Botany and Zoology are Biology). */
  subject: string;
  standard: string;
  chapter: string;
  topic: string;
  kind: ReelKind;
  /** Easy | Medium | Hard, as the XP counts it (the calibrated difficulty when there is one). */
  difficulty: string;
  questionRating: number;
  /** The student's rating in the subject when it was served. */
  studentRating: number;
  status: ReelStatus;
  servedAt: Date;
  runStartedAt: Date | null;
  usedMs: number;
  /** Times it was set aside. */
  leaves: number;
  outcome: ReelOutcome | null;
  selected: string | null;
  correct: boolean | null;
  /** Time taken, by the server's clock. */
  ms: number | null;
  /** Right in under 20 seconds, never set aside. */
  fast: boolean;
  /** What the rules say it's worth; `xp` is what the award gave after the day's cap and the floor. */
  xpPlanned: number | null;
  xp: number | null;
  /** The rating has taken this answer. */
  rated: boolean;
  /** The answer, the rating and the XP are all saved. */
  applied: boolean;
  settledAt: Date | null;
  expireAt: Date;
}

const ReelServeSchema = new Schema<ReelServeDoc>({
  studentId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  tuitionId: { type: Schema.Types.ObjectId, ref: "Tuition", required: true, index: true },
  questionId: { type: Schema.Types.ObjectId, ref: "Question", required: true },
  subject: { type: String, default: "" },
  standard: { type: String, default: "" },
  chapter: { type: String, default: "" },
  topic: { type: String, default: "" },
  kind: { type: String, enum: REEL_KINDS, required: true },
  difficulty: { type: String, default: "Medium" },
  questionRating: { type: Number, required: true },
  studentRating: { type: Number, required: true },
  status: { type: String, enum: ["ready", "live", "paused", "done", "dropped"], default: "ready" },
  servedAt: { type: Date, required: true },
  runStartedAt: { type: Date, default: null },
  usedMs: { type: Number, default: 0 },
  leaves: { type: Number, default: 0 },
  outcome: { type: String, enum: ["right", "wrong", "timeout", "skip", null], default: null },
  selected: { type: String, default: null },
  correct: { type: Boolean, default: null },
  ms: { type: Number, default: null },
  fast: { type: Boolean, default: false },
  xpPlanned: { type: Number, default: null },
  xp: { type: Number, default: null },
  rated: { type: Boolean, default: false },
  applied: { type: Boolean, default: false },
  settledAt: { type: Date, default: null },
  expireAt: { type: Date, required: true },
});

// The student's queue (unanswered reels, oldest first) and their history of a question.
ReelServeSchema.index({ studentId: 1, status: 1, servedAt: 1 });
ReelServeSchema.index({ studentId: 1, questionId: 1, servedAt: -1 });
ReelServeSchema.index({ studentId: 1, servedAt: -1 });
ReelServeSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export default models.ReelServe || model<ReelServeDoc>("ReelServe", ReelServeSchema);
