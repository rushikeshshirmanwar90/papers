import { Schema, model, models, type Types } from "mongoose";

/**
 * A topic brief: what a test's questions on one topic have in common (concepts, formulas, traps) and a
 * one-line note per question, written by the local model from those questions' own solutions
 * (lib/topic-briefs.ts). Shared by every student of the test; nothing about a student is stored.
 * The id is a hash of the prompt version, model, topic and the exact questions, so an edited
 * question gets a new brief and identical questions in another test reuse this one.
 */
export interface TopicBriefDoc {
  _id: string;
  /** Tests this brief was made for or found by. */
  testIds: Types.ObjectId[];
  subject: string;
  standard: string;
  chapter: string;
  topic: string;
  /** Content hashes of the questions it was written from, in prompt order (Q1, Q2, ...). */
  questions: string[];
  /** failed: the model's reply was unusable; not tried again until the prompt or model changes. */
  status: "ready" | "failed";
  brief: {
    concepts: string[];
    formulas: { latex: string; meaning: string }[];
    traps: string[];
    /** Keyed by question content hash, so a test can match its own questions. */
    notes: { question: string; note: string }[];
  } | null;
  /** Why a failed brief failed, for whoever looks into it. */
  error?: string;
  /** Tests whose teacher hid it from their students; other tests sharing the brief are unaffected. */
  hiddenFor: Types.ObjectId[];
  /** Students who said it is wrong or unclear, once each per test; their teacher sees how many. */
  reports: { testId: Types.ObjectId; studentId: Types.ObjectId; at: Date }[];
  model: string;
  promptVersion: number;
  createdAt: Date;
}

const TopicBriefSchema = new Schema<TopicBriefDoc>(
  {
    _id: { type: String, required: true },
    testIds: { type: [Schema.Types.ObjectId], default: [], index: true },
    subject: { type: String, default: "" },
    standard: { type: String, default: "" },
    chapter: { type: String, default: "" },
    topic: { type: String, default: "" },
    questions: { type: [String], default: [] },
    status: { type: String, enum: ["ready", "failed"], required: true },
    brief: { type: Schema.Types.Mixed, default: null },
    error: { type: String },
    hiddenFor: { type: [Schema.Types.ObjectId], default: [] },
    reports: { type: [new Schema({ testId: Schema.Types.ObjectId, studentId: Schema.Types.ObjectId, at: Date }, { _id: false })], default: [] },
    model: { type: String, required: true },
    promptVersion: { type: Number, required: true },
    createdAt: { type: Date, default: () => new Date() },
  },
  { collection: "ai_test_topic_briefs", versionKey: false }
);

export default models.TopicBrief || model<TopicBriefDoc>("TopicBrief", TopicBriefSchema);
