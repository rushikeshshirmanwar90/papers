import { Schema, model, models, Types, type Document } from "mongoose";
import type { AnswerType, Difficulty, ExamCategory, Section, Standard, Subject } from "@shared/types";

export interface QuestionDoc extends Document {
  paperId: Types.ObjectId;
  questionNumber: number;
  subject: Subject;
  examCategory?: ExamCategory;
  standard?: Standard;
  chapter?: string;
  topic?: string;
  section: Section;
  questionText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctAnswer: string;
  answerType: AnswerType;
  difficulty: Difficulty;
  /**
   * The difficulty from students' first-try answers (lib/difficulty), written nightly when
   * DIFFICULTY_CALIBRATION=true. `difficulty` above stays the bank's label. Missing until calibrated.
   */
  calibration?: { difficulty: Difficulty; solveRate: number; rawRate: number; answers: number; calibrated: boolean; version: number; at: Date } | null;
  explanation?: string;
  source?: string;
  diagramUrls?: string[];
  explanationDiagramUrls?: string[];
  optionDiagramUrls?: { A: string[]; B: string[]; C: string[]; D: string[] };
  /** The question's id on Vedclass, set by the extractor. */
  vedclassId?: number;
  /** Part of a previous-year paper loaded by the extractor (extractor/pyq_jobs.py). */
  pyqPaper?: boolean;
  /**
   * A previous-year paper's copy of a question the bank already has. It shows
   * in its paper but not in bank-wide lists (PYQ practice, search, filters,
   * syllabus), so those never list the same question twice.
   */
  bankCopy?: boolean;
  /**
   * Broken data a person must fix; left out of practice and new tests until fixed. Reasons are the
   * option problems from scripts/flag-broken-mcq-options.mjs, or "missing-diagram" for a question
   * whose figure no longer exists anywhere (set by hand, e.g. Vedclass image 210425.jpg).
   */
  reviewFlags?: { options: string[]; flaggedAt?: Date };
}

const QuestionSchema = new Schema<QuestionDoc>({
  paperId: { type: Schema.Types.ObjectId, ref: "Paper", required: true },
  questionNumber: { type: Number, required: true },
  subject: {
    type: String,
    enum: ["Physics", "Chemistry", "Mathematics", "Biology", "Botany", "Zoology", "Science"],
    required: true,
  },
  examCategory: { type: String, enum: ["Foundation", "JEE/NEET"], default: "JEE/NEET" },
  standard: { type: String, enum: ["9th", "10th", "11th", "12th"], default: "11th" },
  chapter: { type: String, default: "" },
  topic: { type: String, default: "" },
  section: { type: String, enum: ["A", "B"], default: "A" },
  questionText: { type: String, required: true },
  optionA: { type: String, default: "" },
  optionB: { type: String, default: "" },
  optionC: { type: String, default: "" },
  optionD: { type: String, default: "" },
  correctAnswer: { type: String, default: "" },
  answerType: { type: String, enum: ["MCQ", "Numerical", "Bonus", "Descriptive"], default: "MCQ" },
  difficulty: { type: String, enum: ["Easy", "Medium", "Hard"], default: "Medium" },
  calibration: {
    type: new Schema(
      { difficulty: String, solveRate: Number, rawRate: Number, answers: Number, calibrated: Boolean, version: Number, at: Date },
      { _id: false }
    ),
    default: undefined,
  },
  explanation: { type: String, default: "" },
  source: { type: String, default: "" },
  diagramUrls: { type: [String], default: [] },
  explanationDiagramUrls: { type: [String], default: [] },
  optionDiagramUrls: {
    type: new Schema(
      {
        A: { type: [String], default: [] },
        B: { type: [String], default: [] },
        C: { type: [String], default: [] },
        D: { type: [String], default: [] },
      },
      { _id: false }
    ),
    default: () => ({ A: [], B: [], C: [], D: [] }),
  },
  vedclassId: { type: Number },
  pyqPaper: { type: Boolean },
  bankCopy: { type: Boolean },
  /** Set by scripts/flag-broken-mcq-options.mjs: why this question's options need a person to fix them. */
  reviewFlags: {
    type: new Schema({ options: { type: [String], default: undefined }, flaggedAt: Date }, { _id: false }),
    default: undefined,
  },
});

/** Leaves out previous-year papers' copies of bank questions; see bankCopy. */
export const NOT_A_BANK_COPY = { bankCopy: { $ne: true } } as const;

/** Leaves out questions flagged for review (broken options) until a person fixes them. */
export const NOT_FLAGGED = { "reviewFlags.options.0": { $exists: false } } as const;

// A paper's questions in order; per-paper subject counts (/api/papers) read
// straight from the index; the filters the apps search by; a question's
// Vedclass id. The Vedclass extractor (extractor/papers_db.py) creates the
// same four.
QuestionSchema.index({ paperId: 1, questionNumber: 1 });
QuestionSchema.index({ paperId: 1, subject: 1 });
QuestionSchema.index({ standard: 1, subject: 1, chapter: 1, topic: 1 });
QuestionSchema.index({ vedclassId: 1 }, { sparse: true });

// Full-text search across question text, options and explanation.
// Used by /api/questions?search=… instead of a slow regex scan.
QuestionSchema.index(
  { questionText: "text", optionA: "text", optionB: "text", optionC: "text", optionD: "text", explanation: "text", chapter: "text", topic: "text", source: "text" },
  { name: "question_text_search", weights: { questionText: 10, chapter: 5, topic: 5, optionA: 2, optionB: 2, optionC: 2, optionD: 2, explanation: 1, source: 1 } }
);

// bankCopy filter used on almost every bank-wide query.
QuestionSchema.index({ bankCopy: 1 }, { sparse: true });

// answerType filter used by practice, PYQ and test builder.
QuestionSchema.index({ answerType: 1 });

export default models.Question || model<QuestionDoc>("Question", QuestionSchema);
