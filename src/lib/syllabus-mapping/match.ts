// Text evidence for syllabus mappings. Everything here is deterministic: the
// same labels always give the same answer, and nothing is semantic or fuzzy.
// A heading counts as named by a syllabus text only when its words appear
// there in order, as a phrase; weaker overlap is reported separately so it can
// only ever produce a candidate.

const STOP = new Set(["a", "an", "the", "of", "in", "and", "or", "to", "for", "its", "their", "with", "by", "on", "at", "from", "as", "is", "are", "be", "into", "it", "s"]);

/** Headings that name no concept of their own. */
const GENERIC = new Set(["introduction", "general introduction", "summary", "exercise", "points to ponder", "conclusion", "appendix", "additional exercise", "miscellaneous example", "miscellaneous exercise"]);

/** Collapses runs of whitespace and trims; nothing else about a label changes. */
export const squash = (label: string) => label.replace(/\s+/g, " ").trim();

const stem = (word: string) => {
  if (word.length <= 3 || /(ss|us|is)$/.test(word)) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  return word.endsWith("s") ? word.slice(0, -1) : word;
};

/** Lower-case word stems: punctuation, "&", apostrophes and plurals don't change a phrase. */
export function words(text: string): string[] {
  return text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map(stem);
}

export const significant = (tokens: string[]) => tokens.filter((t) => !STOP.has(t) && !/^\d+$/.test(t));

export const isGeneric = (heading: string) => GENERIC.has(words(heading).join(" "));

/** The same words, in the same order (after normalizing). */
export const sameWords = (a: string, b: string) => {
  const x = words(a);
  return x.length > 0 && x.join(" ") === words(b).join(" ");
};

/** Whether `phrase` occurs in `text` as a whole run of words. */
export function containsPhrase(text: string[] | string, phrase: string[] | string): boolean {
  const hay = typeof text === "string" ? words(text) : text;
  const needle = typeof phrase === "string" ? words(phrase) : phrase;
  if (!needle.length || needle.length > hay.length) return false;
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** Share of the phrase's significant words found anywhere in the text (0 when it has none). */
export function overlap(text: string[] | string, phrase: string): number {
  const hay = new Set(typeof text === "string" ? words(text) : text);
  const needle = [...new Set(significant(words(phrase)))];
  return needle.length ? needle.filter((w) => hay.has(w)).length / needle.length : 0;
}

/**
 * Bank chapter labels sometimes split an NCERT chapter ("1 Motion in a Plane:
 * Vectors") or number it ("3-4. Matrices and Determinants"). `whole` is the
 * label without its leading number; `parent` is the part before the first
 * colon when there is one (the NCERT chapter it is a part of).
 */
export function chapterLabel(label: string): { whole: string; parent: string | null } {
  const whole = squash(label).replace(/^\d+(?:\s*-\s*\d+)?\.?\s+(?=\D)/, "");
  const colon = whole.indexOf(":");
  return { whole, parent: colon > 0 ? whole.slice(0, colon).trim() : null };
}
