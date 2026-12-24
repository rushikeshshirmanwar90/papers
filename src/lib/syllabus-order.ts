// Relative, so the ai-learning .mjs files that import this resolve it too.
import orderFile from "./syllabus-order.json";

// The order chapters and topics are taught in, so the syllabus lists them that
// way rather than A→Z. syllabus-order.json is built from the NCERT books by
// ../scripts/ncert-topic-order-build.mts: chapters by NCERT chapter number,
// topics by the NCERT section that teaches them (checked by hand). A name the
// file doesn't know (a chapter or topic added later) comes after the known
// ones, A→Z; a "Mix Examples" topic always comes last.

const order = orderFile as unknown as {
  /** class|subject → chapter names in order. */
  chapters: Record<string, string[]>;
  /** class|subject|chapter → [topic, NCERT section or null] in order. */
  topics: Record<string, [string, string | null][]>;
};

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const isMix = (topic: string) => /^mix(ed)?\s*examples?/i.test(topic.trim());
const UNKNOWN = 1e9;
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

const chapterRank = new Map<string, number>();
for (const [key, chapters] of Object.entries(order.chapters)) {
  chapters.forEach((chapter, i) => chapterRank.set(`${norm(key)}|${norm(chapter)}`, i));
}
const topicRank = new Map<string, number>();
/** Each topic's NCERT section number (null: not in the NCERT chapter), for showing or checking the order. */
const sections = new Map<string, string | null>();
for (const [key, topics] of Object.entries(order.topics)) {
  topics.forEach(([topic, section], i) => {
    topicRank.set(`${norm(key)}|${norm(topic)}`, i);
    sections.set(`${norm(key)}|${norm(topic)}`, section);
  });
}

const rankOfChapter = (standard: string, subject: string, chapter: string) =>
  chapterRank.get(`${norm(standard)}|${norm(subject)}|${norm(chapter)}`) ?? UNKNOWN;
const rankOfTopic = (standard: string, subject: string, chapter: string, topic: string) =>
  isMix(topic) ? UNKNOWN + 1 : topicRank.get(`${norm(standard)}|${norm(subject)}|${norm(chapter)}|${norm(topic)}`) ?? UNKNOWN;

/** Sorts one class and subject's chapters into teaching order. */
export const compareChapters = (standard: string, subject: string) => (a: string, b: string) =>
  rankOfChapter(standard, subject, a) - rankOfChapter(standard, subject, b) || byName(a, b);

/** Sorts one chapter's topics into teaching order. */
export const compareTopics = (standard: string, subject: string, chapter: string) => (a: string, b: string) =>
  rankOfTopic(standard, subject, chapter, a) - rankOfTopic(standard, subject, chapter, b) || byName(a, b);

/** Where a chapter falls in teaching order (for lists that mix classes or subjects); unknown chapters after. */
export const chapterPosition = rankOfChapter;
/** Where a topic falls in its chapter's teaching order; unknown topics after, Mix Examples last. */
export const topicPosition = rankOfTopic;

/** A topic anywhere in the syllabus. AI learning writes classes as "11"/"12"; the bank may say Botany/Zoology. */
export interface SyllabusPlace {
  standard?: string | null;
  subject?: string | null;
  chapter?: string | null;
  topic?: string | null;
}

const CLASS_OF: Record<string, string> = { "11": "11th", "12": "12th" };
const SUBJECT_OF: Record<string, string> = { Botany: "Biology", Zoology: "Biology" };
const CLASSES = ["9th", "10th", "11th", "12th"];

/**
 * Teaching order across classes and subjects, for lists that rank topics by
 * something else first (priority, score) and need a tie-break that isn't A→Z:
 * the earlier class, then the earlier chapter, then the earlier topic. Topics of
 * different subjects at the same place in their books tie (0).
 */
export function compareInSyllabus(a: SyllabusPlace, b: SyllabusPlace) {
  const place = (p: SyllabusPlace) => {
    const standard = CLASS_OF[p.standard ?? ""] ?? p.standard ?? "";
    const subject = SUBJECT_OF[p.subject ?? ""] ?? p.subject ?? "";
    const classAt = CLASSES.indexOf(standard);
    return [
      classAt < 0 ? CLASSES.length : classAt,
      rankOfChapter(standard, subject, p.chapter ?? ""),
      p.topic ? rankOfTopic(standard, subject, p.chapter ?? "", p.topic) : -1,
    ];
  };
  const x = place(a), y = place(b);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The NCERT section that teaches a topic ("2.4"), null when NCERT doesn't, undefined when unknown. */
export const ncertSection = (standard: string, subject: string, chapter: string, topic: string) =>
  sections.get(`${norm(standard)}|${norm(subject)}|${norm(chapter)}|${norm(topic)}`);
