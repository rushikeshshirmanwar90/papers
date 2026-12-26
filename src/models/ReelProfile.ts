import { Schema, model, models, type Document, type Types } from "mongoose";

/** A subject's Reels level: an Elo-style rating (1000 = an average student) and the answers it rests on. */
export interface ReelRating {
  subject: string;
  rating: number;
  answers: number;
}

/** A topic Reels picks from: one of the student's weak or strong topics in AI Learning. */
export interface ReelPlanTopic {
  /** School subject, e.g. "Biology". */
  subject: string;
  /** "11th" | "12th" */
  standard: string;
  chapter: string;
  /** "" for a whole chapter. */
  topic: string;
  title: string;
  /** Foundation | Developing | Proficient | Advanced, when AI Learning has enough answers. */
  understanding: string | null;
  /** Priority "Focus first" (weak topics only). */
  focus: boolean;
}

/** The study plan Reels picks from. Kept here for half an hour: building it is slow. */
export interface ReelPlan {
  weak: ReelPlanTopic[];
  strong: ReelPlanTopic[];
  /** Per subject: more weak topics than strong ones, more strong ones, or even. */
  subjects: { subject: string; lean: "weak" | "strong" | "even" }[];
}

/** One per student: their Reels levels, runs and counts. Written only by lib/reels. */
export interface ReelProfileDoc extends Document {
  studentId: Types.ObjectId;
  tuitionId: Types.ObjectId;
  ratings: ReelRating[];
  /** The place of the next new reel in the 10-reel mix (counts up). */
  slot: number;
  /** Wrong answers and time-outs in a row: 3 make the next question a step easier. */
  wrongRun: number;
  /** Right answers in a row, and the most ever. */
  rightRun: number;
  bestRun: number;
  answered: number;
  correct: number;
  skipped: number;
  timedOut: number;
  plan: ReelPlan | null;
  planAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const PlanTopicSchema = new Schema<ReelPlanTopic>(
  {
    subject: { type: String, required: true },
    standard: { type: String, default: "" },
    chapter: { type: String, required: true },
    topic: { type: String, default: "" },
    title: { type: String, default: "" },
    understanding: { type: String, default: null },
    focus: { type: Boolean, default: false },
  },
  { _id: false }
);

const ReelProfileSchema = new Schema<ReelProfileDoc>(
  {
    studentId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    tuitionId: { type: Schema.Types.ObjectId, ref: "Tuition", required: true, index: true },
    ratings: { type: [new Schema<ReelRating>({ subject: { type: String, required: true }, rating: { type: Number, required: true }, answers: { type: Number, default: 0 } }, { _id: false })], default: [] },
    slot: { type: Number, default: 0 },
    wrongRun: { type: Number, default: 0 },
    rightRun: { type: Number, default: 0 },
    bestRun: { type: Number, default: 0 },
    answered: { type: Number, default: 0 },
    correct: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    timedOut: { type: Number, default: 0 },
    plan: {
      type: new Schema<ReelPlan>(
        {
          weak: { type: [PlanTopicSchema], default: [] },
          strong: { type: [PlanTopicSchema], default: [] },
          subjects: { type: [new Schema({ subject: String, lean: { type: String, enum: ["weak", "strong", "even"] } }, { _id: false })], default: [] },
        },
        { _id: false }
      ),
      default: null,
    },
    planAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export default models.ReelProfile || model<ReelProfileDoc>("ReelProfile", ReelProfileSchema);
