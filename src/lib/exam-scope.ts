// What the JEE/NEET bank holds that the exams no longer ask. These chapters
// were dropped from the official syllabi (JEE Main 2027, NEET UG 2026) and
// from the current NCERT books, and no JEE Main or NEET paper since 2024 asks
// them (checked against the bank's own past-year questions on 2026-12-06).
// Students of JEE and NEET never see them: not in the syllabus, coverage,
// practice or self-assessments. The questions stay in the bank, untouched, for
// programs whose syllabus may still include them (MHT-CET, HSC).
//
// A chapter listed with topics keeps its other topics: only the named ones
// are out (e.g. States of Matter keeps the ideal-gas and kinetic-theory
// topics, which the syllabi still ask).
//
// Labels are exactly as stored in the bank (subject, class, chapter, topic).

import type { SchoolStandard } from "@/lib/school";

interface OutOfSyllabus {
  subject: string;
  standard: SchoolStandard;
  chapter: string;
  /** Only these topics; the whole chapter when absent. */
  topics?: string[];
}

export const OUT_OF_SYLLABUS: readonly OutOfSyllabus[] = [
  { subject: "Physics", standard: "11th", chapter: "Basic Maths" },
  { subject: "Physics", standard: "12th", chapter: "Communication" },
  { subject: "Physics", standard: "12th", chapter: "Universe" },

  { subject: "Chemistry", standard: "11th", chapter: "Environmental Chemistry" },
  { subject: "Chemistry", standard: "11th", chapter: "Hydrogen" },
  { subject: "Chemistry", standard: "11th", chapter: "s-Block Elements" },
  {
    subject: "Chemistry",
    standard: "11th",
    chapter: "States of Matter",
    topics: [
      "Characteristics and Measurable properties of gases",
      "Critical state and Liquefaction of gases",
      "Real gases and Vander waal’s equation",
      "Mix Examples- States of Matter",
    ],
  },
  { subject: "Chemistry", standard: "12th", chapter: "Chemistry in Everyday Life" },
  { subject: "Chemistry", standard: "12th", chapter: "General Principles and Processes of Isolation of Elements" },
  {
    subject: "Chemistry",
    standard: "12th",
    chapter: "Nuclear Chemistry",
    topics: ["Artificial transmutation", "Causes of radioactivity and Group displacement law", "Isotopes-Isotones and Nuclear isomers"],
  },
  { subject: "Chemistry", standard: "12th", chapter: "Polymers" },
  { subject: "Chemistry", standard: "12th", chapter: "Solid State" },
  { subject: "Chemistry", standard: "12th", chapter: "Surface Chemistry", topics: ["Mix Examples-Surface Chemistry"] },

  { subject: "Mathematics", standard: "11th", chapter: "Mathematical Reasoning" },
  { subject: "Mathematics", standard: "11th", chapter: "Mathematical induction" },
  { subject: "Mathematics", standard: "11th", chapter: "Pair of straight lines" },

  { subject: "Biology", standard: "11th", chapter: "Digestion and Absorption" },
  { subject: "Biology", standard: "11th", chapter: "Mineral Nutrition" },
  { subject: "Biology", standard: "11th", chapter: "Transport in Plants" },
  { subject: "Biology", standard: "12th", chapter: "Environmental Issues" },
  { subject: "Biology", standard: "12th", chapter: "Reproduction in Organisms" },
  { subject: "Biology", standard: "12th", chapter: "Strategies for Enhancement in Food Production" },
];

const low = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const chapterKey = (standard: string, chapter: string) => `${standard}|${low(chapter)}`;

// Bank subject names can differ from the school subject (Biology may be Botany/Zoology),
// so a chapter is matched by class and name, which no two subjects share in this list.
const chapters = new Map(OUT_OF_SYLLABUS.map((o) => [chapterKey(o.standard, o.chapter), o.topics ? new Set(o.topics.map(low)) : null]));

/** Whether a stored chapter (and topic) is outside the JEE/NEET syllabus. */
export function outOfSyllabus(standard: string, chapter: string, topic?: string | null): boolean {
  if (!chapters.has(chapterKey(standard, chapter))) return false;
  const topics = chapters.get(chapterKey(standard, chapter));
  return !topics || (topic != null && topics.has(low(topic)));
}

/** The Mongo condition that leaves out every question outside the JEE/NEET syllabus. */
export const IN_SYLLABUS = {
  $nor: OUT_OF_SYLLABUS.map((o) => ({ standard: o.standard, chapter: o.chapter, ...(o.topics ? { topic: { $in: o.topics } } : {}) })),
} as const;
