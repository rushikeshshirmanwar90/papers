import { requireUser } from "@/lib/auth";
import { badRequest, readJson, route } from "@/lib/http";
import { coverageFor } from "@/lib/syllabus";
import { programOf } from "@/lib/school";
import { EMPTY_SUMMARY, timetableSummaries } from "@/lib/timetable";
import { asDuplicateName, batchNames, batchOut, findBatch, mustHaveUniqueName, mustKeepStudentsFitting, readBatch, studentOut, teacherNames } from "@/lib/tuition";
import { forgetSession } from "@/lib/session-cache";
import Announcement from "@/models/Announcement";
import SyllabusProgress from "@/models/SyllabusProgress";
import TimetableEntry from "@/models/TimetableEntry";
import User, { type UserDoc } from "@/models/User";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

/**
 * A batch with its students and syllabus coverage. Coverage scans the question
 * bank, so screens that don't show it ask with ?coverage=0 and get {}. Screens
 * that show only the coverage ask with ?coverage=only and get no students.
 */
export const GET = route<Ctx>(async (req, { params }) => {
  const { tuitionId } = await requireUser(req, "tuition");
  const batch = await findBatch(tuitionId, params.id);
  if (req.nextUrl.searchParams.get("coverage") === "only") {
    const coverage = await coverageFor([batch]);
    return { batch: { id: String(batch._id), coverage: coverage.get(String(batch._id)) ?? {} }, students: [] };
  }
  const [students, names, batchNameMap, coverage, classes] = await Promise.all([
    User.find({ tuitionId, role: "student", batchId: batch._id }).sort({ name: 1 }) as Promise<UserDoc[]>,
    teacherNames(tuitionId),
    batchNames(tuitionId),
    req.nextUrl.searchParams.get("coverage") === "0" ? Promise.resolve(new Map<string, Record<string, never>>()) : coverageFor([batch]),
    timetableSummaries(tuitionId, [batch._id as never]),
  ]);
  return {
    batch: { ...batchOut(batch, names, students.length, classes.get(String(batch._id)) ?? EMPTY_SUMMARY), coverage: coverage.get(String(batch._id)) ?? {} },
    students: students.map((s) => studentOut(s, batchNameMap)),
  };
});

export const PATCH = route<Ctx>(async (req, { params }) => {
  const { tuitionId } = await requireUser(req, "tuition");
  const batch = await findBatch(tuitionId, params.id);
  const before = { program: programOf(batch), standard: batch.standard ?? null, subjects: [...batch.subjects] };
  const fields = await readBatch(await readJson(req), tuitionId, batch);
  if (typeof fields.name === "string" && fields.name.trim().toLowerCase() !== batch.name.trim().toLowerCase()) await mustHaveUniqueName(tuitionId, fields.name, batch._id);
  batch.set(fields);
  await mustKeepStudentsFitting(batch, before);
  // A subject with classes in the timetable stays until its classes are removed.
  const dropped = before.subjects.filter((s) => !batch.subjects.includes(s));
  if (dropped.length) {
    const inUse = await TimetableEntry.distinct("subject", { batchId: batch._id, subject: { $in: dropped } });
    if (inUse.length) throw badRequest(`${inUse.join(", ")} still ${inUse.length === 1 ? "has" : "have"} classes in this batch's timetable. Remove those classes first.`);
  }
  await batch.save().catch(asDuplicateName);
  const [count, classes] = await Promise.all([
    User.countDocuments({ tuitionId, role: "student", batchId: batch._id }),
    timetableSummaries(tuitionId, [batch._id as never]),
  ]);
  return { batch: batchOut(batch, await teacherNames(tuitionId), count, classes.get(String(batch._id)) ?? EMPTY_SUMMARY) };
});

/** Deletes the batch with its timetable and syllabus progress; test history is retained. Its students stay enrolled, without a batch. */
export const DELETE = route<Ctx>(async (req, { params }) => {
  const { tuitionId } = await requireUser(req, "tuition");
  const batch = await findBatch(tuitionId, params.id);
  const students = await User.find({ tuitionId, batchId: batch._id }).distinct("_id");
  await Promise.all([
    User.updateMany({ tuitionId, batchId: batch._id }, { batchId: null }),
    SyllabusProgress.deleteMany({ batchId: batch._id }),
    TimetableEntry.deleteMany({ batchId: batch._id }),
    // Notices to this batch alone go; others just stop listing it (an empty
    // list would mean "every batch").
    Announcement.deleteMany({ tuitionId, batchIds: { $size: 1, $all: [batch._id] } }),
  ]);
  await Announcement.updateMany({ tuitionId, batchIds: batch._id }, { $pull: { batchIds: batch._id } });
  await batch.deleteOne();
  await forgetSession(...students);
  return { ok: true };
});
