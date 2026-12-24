import { Schema, model, models, type Document, type Types } from "mongoose";

/**
 * A student's league XP on one board for one IST week (XP_LEVELS_LEADERBOARD_PLAN.md §7).
 * Written only by lib/engagement (award and the backfill). `board` is "batch" (boardKey = the
 * batch id) or "cohort" (boardKey = tuition|program|class|academic year). Late-night XP never
 * counts. `hidden` copies the student's "hide me" choice, so lists can leave them out cheaply.
 */
export interface LeagueScoreDoc extends Document {
  weekKey: string;
  board: "batch" | "cohort";
  boardKey: string;
  tuitionId: Types.ObjectId;
  studentId: Types.ObjectId;
  xp: number;
  /** When the score last rose: of two equal scores, the one reached first ranks higher. */
  reachedAt: Date;
  hidden: boolean;
}

const LeagueScoreSchema = new Schema<LeagueScoreDoc>({
  weekKey: { type: String, required: true },
  board: { type: String, enum: ["batch", "cohort"], required: true },
  boardKey: { type: String, required: true },
  tuitionId: { type: Schema.Types.ObjectId, ref: "Tuition", required: true },
  studentId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  xp: { type: Number, default: 0 },
  reachedAt: { type: Date, required: true },
  hidden: { type: Boolean, default: false },
});

LeagueScoreSchema.index({ weekKey: 1, board: 1, boardKey: 1, studentId: 1 }, { unique: true });
LeagueScoreSchema.index({ weekKey: 1, board: 1, boardKey: 1, hidden: 1, xp: -1, reachedAt: 1 });
LeagueScoreSchema.index({ studentId: 1 });

export default models.LeagueScore || model<LeagueScoreDoc>("LeagueScore", LeagueScoreSchema);
