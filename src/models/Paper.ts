import { Schema, model, models, type Document } from "mongoose";
import type { ExamCategory, ExamType, Standard, Subject, Difficulty } from "@shared/types";

export interface PaperDoc extends Document {
  title: string;
  examType: ExamType;
  examCategory?: ExamCategory;
  standard?: Standard;
  chapter?: string;
  topic?: string;
  difficulty?: Difficulty;
  year: number;
  subjects: Subject[];
  totalQuestions: number;
  pdfUrl: string;
  uploadedDate: Date;
}

const PaperSchema = new Schema<PaperDoc>({
  title: { type: String, required: true, trim: true },
  examType: { type: String, enum: ["JEE", "NEET", "Foundation"], required: true },
  examCategory: { type: String, enum: ["Foundation", "JEE/NEET"], default: "JEE/NEET" },
  standard: { type: String, enum: ["9th", "10th", "11th", "12th"], default: "11th" },
  chapter: { type: String, default: "" },
  topic: { type: String, default: "" },
  difficulty: { type: String, enum: ["Easy", "Medium", "Hard", "Mid"], default: "Medium" },
  year: { type: Number, required: true },
  subjects: [
    {
      type: String,
      enum: ["Physics", "Chemistry", "Mathematics", "Biology", "Botany", "Zoology", "Science"],
    },
  ],
  totalQuestions: { type: Number, default: 0 },
  // The uploaded PDF; empty for papers imported from a question bank, which have no file.
  pdfUrl: { type: String, default: "" },
  uploadedDate: { type: Date, default: Date.now },
});

// Papers list ordered by upload date; exam-type breakdown used by /api/dashboard.
PaperSchema.index({ uploadedDate: -1 });
PaperSchema.index({ examType: 1 });
// Filtering by category, standard and subject (array field).
PaperSchema.index({ examCategory: 1, standard: 1 });
PaperSchema.index({ subjects: 1 });

export default models.Paper || model<PaperDoc>("Paper", PaperSchema);
