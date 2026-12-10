// Shapes the owner routes (/api/tuition/…) return, as the console uses them.

export type ProgramKey = "JEE" | "NEET" | "MHT_CET_PCM" | "MHT_CET_PCB" | "HSC_SCIENCE" | "GENERAL";
export type Subject = "Physics" | "Chemistry" | "Mathematics" | "Biology";

export const PROGRAM_LABEL: Record<ProgramKey, string> = {
  JEE: "JEE",
  NEET: "NEET",
  MHT_CET_PCM: "MHT-CET PCM",
  MHT_CET_PCB: "MHT-CET PCB",
  HSC_SCIENCE: "HSC Science",
  GENERAL: "General Tuition",
};

/** Programs new batches and students can have (the server's OFFERED_PROGRAMS). */
export const OFFERED: ProgramKey[] = ["JEE", "NEET"];

export const PROGRAM_SUBJECTS: Record<ProgramKey, Subject[]> = {
  JEE: ["Physics", "Chemistry", "Mathematics"],
  NEET: ["Physics", "Chemistry", "Biology"],
  MHT_CET_PCM: ["Physics", "Chemistry", "Mathematics"],
  MHT_CET_PCB: ["Physics", "Chemistry", "Biology"],
  HSC_SCIENCE: ["Physics", "Chemistry", "Mathematics", "Biology"],
  GENERAL: ["Physics", "Chemistry", "Mathematics", "Biology"],
};

export const ALL_SUBJECTS: Subject[] = ["Physics", "Chemistry", "Mathematics", "Biology"];

export const programLabel = (p: ProgramKey | null | undefined) => (p ? PROGRAM_LABEL[p] ?? p : "Not set");

export interface Student {
  id: string;
  name: string;
  email: string;
  phone: string;
  parentPhone: string;
  program: ProgramKey | null;
  standard: "11th" | "12th" | null;
  batch: { id: string; name: string } | null;
  active: boolean;
  accountStatus: "invited" | "active";
  invitationStatus: "pending_send" | "sent" | "send_failed" | null;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface Teacher {
  id: string;
  name: string;
  email: string;
  phone: string;
  subjects: Subject[];
  active: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  batches: { id: string; name: string; subject: Subject }[];
}

export interface Batch {
  id: string;
  name: string;
  program: ProgramKey | null;
  standard: "11th" | "12th" | null;
  bothStandards: boolean;
  academicYear: string | null;
  subjects: Subject[];
  venue: string;
  weeklyMinutes: number;
  teachers: { teacherId: string; name: string; subject: Subject }[];
  studentCount: number;
}

export const classLabel = (b: Pick<Batch, "standard" | "bothStandards">) => b.standard ?? (b.bothStandards ? "11th & 12th" : "Class not set");

/** Whether a student of this program and class may be put in the batch (the server's fitProblem). */
export const fits = (s: { program: ProgramKey | null; standard: string | null }, b: Batch) =>
  (!s.program || !b.program || s.program === b.program) && (!s.standard || !b.standard || s.standard === b.standard);

export const errorText = (e: unknown, fallback = "Couldn't do that.") => (e instanceof Error ? e.message : fallback);

/** The academic year now and the next, like "2026-2027" (new batches start in April). */
export function academicYears(): string[] {
  const now = new Date();
  const start = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  return [start - 1, start, start + 1].map((y) => `${y}-${y + 1}`);
}
