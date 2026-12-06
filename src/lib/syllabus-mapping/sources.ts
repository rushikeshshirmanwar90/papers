import type { Db } from "mongodb";
import { retrievableText } from "@/lib/ai-learning/textbook-context";
import { otherFilter, pyqFilter } from "@/lib/pyq";
import { BANK_SUBJECTS } from "@/lib/syllabus";
import type { BankCell, TextbookSection } from "./build";

// Read-only inputs for the mapping import, taken from the app database.
// Section text never leaves this module: only its size and whether the
// existing retrieval checks accept it.

const MAX_SOURCE = 24001; // as textbook-context.ts

/** Every stored NCERT section with its book, chapter and retrieval quality. */
export async function readTextbookSections(db: Db): Promise<TextbookSection[]> {
  const rows = await db.collection("textbooks").aggregate([
    { $unwind: "$chapters" },
    { $unwind: "$chapters.topics" },
    { $project: { _id: 0, bookId: { $toString: "$_id" }, bookCodes: { $ifNull: ["$bookCodes", []] }, title: 1, standard: 1, subject: 1, exams: { $ifNull: ["$exams", []] },
      chapterNumber: "$chapters.chapterNumber", chapter: "$chapters.name", code: "$chapters.code", part: "$chapters.part", pdfPath: "$chapters.pdfPath",
      sectionNumber: "$chapters.topics.topicNumber", section: "$chapters.topics.name",
      content: { $substrCP: [{ $ifNull: ["$chapters.topics.content", ""] }, 0, MAX_SOURCE] },
      text: { $cond: [{ $eq: [{ $trim: { input: { $ifNull: ["$chapters.topics.content", ""] } } }, ""] }, { $substrCP: [{ $ifNull: ["$chapters.topics.text", ""] }, 0, MAX_SOURCE] }, ""] } } },
  ], { maxTimeMS: 60000 }).toArray();
  return rows.map((r) => {
    const text = String((r.content as string)?.trim() ? r.content : r.text || "");
    const name = String(r.section ?? ""), number = String(r.sectionNumber ?? "");
    const check = retrievableText(text, name, number);
    return {
      bookId: r.bookId, bookCodes: r.bookCodes, bookTitle: r.title ?? "", standard: r.standard, subject: r.subject, exams: r.exams,
      chapterNumber: Number(r.chapterNumber), chapter: String(r.chapter ?? ""), code: String(r.code ?? ""), part: r.part ?? null, pdfPath: r.pdfPath ?? null,
      sectionNumber: number, section: name, chars: text.length, flags: check.quality.flags,
      // The same acceptance retrieveTextbookContext applies before any explanation.
      retrievable: check.ok,
    } satisfies TextbookSection;
  });
}

/** Question counts per bank cell and pool (the existing PYQ filter of each bank, and "others"), for the coverage report. */
export async function readBankCounts(db: Db) {
  const counts = new Map<string, { "pyqs:JEE": number; "pyqs:NEET": number; others: number }>();
  for (const subject of ["Physics", "Chemistry", "Mathematics", "Biology"] as const) {
    const pools = { "pyqs:JEE": pyqFilter("JEE", subject), "pyqs:NEET": pyqFilter("NEET", subject), others: otherFilter(subject) };
    for (const [pool, filter] of Object.entries(pools) as [keyof typeof pools, Record<string, unknown>][]) {
      const rows = await db.collection("questions").aggregate<{ _id: BankCell; n: number }>([
        { $match: { ...filter, standard: { $in: ["11th", "12th"] }, chapter: { $nin: ["", null] } } },
        { $group: { _id: { subject: "$subject", standard: "$standard", chapter: "$chapter", topic: { $ifNull: ["$topic", ""] } }, n: { $sum: 1 } } },
      ], { maxTimeMS: 60000 }).toArray();
      for (const r of rows) {
        const key = JSON.stringify([r._id.subject, r._id.standard, r._id.chapter, r._id.topic]);
        const entry = counts.get(key) ?? { "pyqs:JEE": 0, "pyqs:NEET": 0, others: 0 };
        entry[pool] += r.n;
        counts.set(key, entry);
      }
    }
  }
  return counts;
}

/** The bank's chapter/topic cells exactly as the Syllabus tab lists them (syllabus.ts loadSyllabus). */
export async function readBankCells(db: Db): Promise<BankCell[]> {
  const subjects = [...new Set(Object.values(BANK_SUBJECTS).flat())];
  const rows = await db.collection("questions").aggregate<{ _id: BankCell }>([
    { $match: { bankCopy: { $ne: true }, examCategory: "JEE/NEET", standard: { $in: ["11th", "12th"] }, subject: { $in: subjects }, chapter: { $nin: ["", null] } } },
    { $group: { _id: { subject: "$subject", standard: "$standard", chapter: "$chapter", topic: { $ifNull: ["$topic", ""] } } } },
  ], { maxTimeMS: 60000 }).toArray();
  return rows.map((r) => r._id);
}
