// What a student sees for a chapter or topic name. The name itself stays the
// key: it is what Question.chapter/topic store and what questions are fetched
// by, and what progress, Learn page ids, syllabus mappings and AI explanations
// are saved under, so only text meant for people uses this. Mirrors
// pcmb-paper/src/features/syllabus/syllabus-label.ts.
//
// The bank numbers the parts of a chapter it splits ("1 Motion in a Plane:
// Vectors", "2 Motion in a Plane", "3-4. Matrices and Determinants", "Mix
// Examples- 6-1.Equilibrium (…)"). Those part numbers aren't chapter numbers and
// only some chapters have them; the lists are already in teaching order, so the
// label leaves them out. An ordinal stays: "2 nd Law…" reads "2nd Law…".

/** The name as shown: "1 Motion in a Plane: Vectors" → "Motion in a Plane: Vectors". */
export function syllabusLabel(name: string): string;
export function syllabusLabel(name: string | null | undefined): string | null | undefined;
export function syllabusLabel(name: string | null | undefined) {
  if (!name) return name;
  return name
    .replace(/^(\d+)\s+(st|nd|rd|th)\b/i, "$1$2")
    .replace(/^\d+(?:-\d+)*(?:\.\s*|\s+)(?=[A-Z])/, "")
    .replace(/\b\d+(?:-\d+)+\.\s*(?=[A-Z])/g, "");
}
