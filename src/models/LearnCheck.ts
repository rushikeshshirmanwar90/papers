import { Schema, model, models, type Document, type Types } from "mongoose";

/**
 * "Learn & check" (XP_LEVELS_LEADERBOARD_PLAN.md §6): a student opened a topic's AI explanation
 * on an IST day, then answers check questions of that topic. Three distinct answers that day
 * complete it (completedAt) and earn the bonus once. Written only by lib/engagement/learn-check.ts.
 */
export interface LearnCheckDoc extends Document {
  studentId: Types.ObjectId;
  tuitionId: Types.ObjectId;
  /** The Learn page's node id (JSON [version, subject, class, chapter, topic, subtopic]). */
  cell: string;
  /** IST 'YYYY-MM-DD'. */
  date: string;
  chapter: string;
  topic: string;
  openedAt: Date;
  /** Question ids answered as checks (at most `needed`). */
  answered: string[];
  completedAt: Date | null;
}

const LearnCheckSchema = new Schema<LearnCheckDoc>({
  studentId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  tuitionId: { type: Schema.Types.ObjectId, ref: "Tuition", required: true },
  cell: { type: String, required: true },
  date: { type: String, required: true },
  chapter: { type: String, default: "" },
  topic: { type: String, default: "" },
  openedAt: { type: Date, required: true },
  answered: { type: [String], default: [] },
  completedAt: { type: Date, default: null },
});

LearnCheckSchema.index({ studentId: 1, cell: 1, date: 1 }, { unique: true });

export default models.LearnCheck || model<LearnCheckDoc>("LearnCheck", LearnCheckSchema);
