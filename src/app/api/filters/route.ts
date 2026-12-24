import { NextRequest, NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import Question, { NOT_A_BANK_COPY } from "@/models/Question";
import { buildFilter } from "@/lib/queryFilters";
import { examFilterOf } from "@/lib/examFilter";
import { HttpError } from "@/lib/http";
import { chapterPosition, topicPosition } from "@/lib/syllabus-order";

// Chapters and topics grow with every upload. Without this, Next pre-renders
// the route at build time and keeps serving that (often empty) snapshot.
export const dynamic = "force-dynamic";

const EXAM_CATEGORIES = ["Foundation", "JEE/NEET"];
const STANDARDS = [
  { category: "Foundation", values: ["9th", "10th"] },
  { category: "JEE/NEET", values: ["11th", "12th"] },
];
const BASE_SUBJECTS = ["Physics", "Chemistry", "Mathematics", "Biology", "Science"];
const LEVELS = ["Easy", "Mid", "Hard"];

const nonEmpty = (values: unknown[]) =>
  Array.from(new Set(values.filter((v): v is string => typeof v === "string" && v.trim() !== ""))).sort(
    (a, b) => a.localeCompare(b, undefined, { numeric: true })
  );

// Chapters and topics are listed in teaching order (syllabus-order.ts), not A→Z.
// A name found under several classes or subjects takes its earliest place.
const CLASS_ORDER = ["9th", "10th", "11th", "12th"];
const SCHOOL_SUBJECT: Record<string, string> = { Botany: "Biology", Zoology: "Biology" };
const before = (x: number[], y: number[]) => { for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
const keepEarliest = (places: Map<string, number[]>, name: string, place: number[]) => {
  const seen = places.get(name);
  if (!seen || before(place, seen) < 0) places.set(name, place);
};
const inTeachingOrder = (names: string[], places: Map<string, number[]>) =>
  nonEmpty(names).sort((a, b) => before(places.get(a) ?? [], places.get(b) ?? []) || a.localeCompare(b, undefined, { numeric: true }));

// Optional query params (examCategory, standard, subject, chapter) narrow the
// chapter and topic lists to what actually exists under that selection, so
// the apps' dropdowns only offer choices that return questions. Every
// question carries its paper's chapter/topic, so questions alone are enough.
//
// chapterCounts and topicCounts say how many questions each one holds, so a
// teacher can see where the questions are. They count what /api/questions
// returns by default, i.e. everything but Descriptive questions.
// chapterTopics lists each chapter's topics, for picking topics across
// several chapters; ?chapter may repeat to narrow topics to several.
// ?exam=JEE|NEET narrows all of it to that exam's questions (lib/examBank.ts).
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  try {
    let exam: ReturnType<typeof examFilterOf>;
    try {
      exam = examFilterOf(searchParams);
    } catch (error) {
      if (error instanceof HttpError) return NextResponse.json({ error: error.message }, { status: error.status });
      throw error;
    }
    await connectDB();

    const scope = new URLSearchParams(searchParams);
    scope.delete("chapter");
    scope.delete("topic");
    scope.delete("level");
    scope.delete("difficulty");
    const chosenChapters = new Set(
      searchParams
        .getAll("chapter")
        .map((value) => value.trim().toLowerCase())
        .filter((value) => value && value !== "all")
    );

    // One pass over the selection gives every chapter, every topic, and both counts.
    const [groups, subjects] = await Promise.all([
      Question.aggregate<{ _id: { standard?: string; subject?: string; chapter?: string; topic?: string }; count: number }>([
        {
          $match: {
            ...buildFilter(scope, "subject"),
            ...NOT_A_BANK_COPY,
            ...(exam ? { $and: exam.conditions } : {}),
            ...(exam?.subjects ? { subject: { $in: exam.subjects } } : {}),
          },
        },
        {
          $group: {
            _id: { standard: "$standard", subject: "$subject", chapter: "$chapter", topic: "$topic" },
            count: { $sum: { $cond: [{ $eq: ["$answerType", "Descriptive"] }, 0, 1] } },
          },
        },
      ]),
      Question.distinct("subject"),
    ]);

    const chapterCounts: Record<string, number> = {};
    const topicCounts: Record<string, number> = {};
    const chapterTopics: Record<string, string[]> = {};
    const chapterPlaces = new Map<string, number[]>();
    const topicPlaces = new Map<string, number[]>();
    const topicInChapterPlaces = new Map<string, Map<string, number[]>>();
    for (const { _id, count } of groups) {
      const chapterName = _id.chapter?.trim();
      const topicName = _id.topic?.trim();
      const standard = _id.standard ?? "";
      const subject = SCHOOL_SUBJECT[_id.subject ?? ""] ?? _id.subject ?? "";
      const classAt = CLASS_ORDER.includes(standard) ? CLASS_ORDER.indexOf(standard) : CLASS_ORDER.length;
      const chapterPlace = chapterName ? [classAt, chapterPosition(standard, subject, chapterName)] : [];
      if (chapterName) {
        chapterCounts[chapterName] = (chapterCounts[chapterName] ?? 0) + count;
        keepEarliest(chapterPlaces, chapterName, chapterPlace);
      }
      if (chapterName && topicName) {
        (chapterTopics[chapterName] ??= []).push(topicName);
        if (!topicInChapterPlaces.has(chapterName)) topicInChapterPlaces.set(chapterName, new Map());
        keepEarliest(topicInChapterPlaces.get(chapterName)!, topicName, [topicPosition(standard, subject, chapterName, topicName)]);
      }
      // Topics are narrowed to the chosen chapters, matched the way buildFilter matches them.
      if (topicName && (!chosenChapters.size || chosenChapters.has(chapterName?.toLowerCase() ?? ""))) {
        topicCounts[topicName] = (topicCounts[topicName] ?? 0) + count;
        keepEarliest(topicPlaces, topicName, [...chapterPlace, topicPosition(standard, subject, chapterName ?? "", topicName)]);
      }
    }
    for (const name of Object.keys(chapterTopics)) chapterTopics[name] = inTeachingOrder(chapterTopics[name], topicInChapterPlaces.get(name)!);

    return NextResponse.json({
      examCategories: EXAM_CATEGORIES,
      standards: STANDARDS,
      subjects: nonEmpty([...subjects, ...BASE_SUBJECTS]),
      chapters: inTeachingOrder(Object.keys(chapterCounts), chapterPlaces),
      topics: inTeachingOrder(Object.keys(topicCounts), topicPlaces),
      chapterCounts,
      topicCounts,
      chapterTopics,
      levels: LEVELS,
    });
  } catch (err) {
    console.error("Fetch filters error:", err);
    return NextResponse.json({ error: "Failed to fetch filters" }, { status: 500 });
  }
}
