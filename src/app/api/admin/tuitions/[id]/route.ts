import { Types } from "mongoose";
import { requireAdmin } from "@/lib/admin";
import { deleteTuition } from "@/lib/delete-tuition";
import { badRequest, isObjectId, notFound, readJson, route, text } from "@/lib/http";
import { planView } from "@/lib/plan-state";
import { readTuitionProfile } from "@/lib/tuition-register";
import { PROGRAM_INFO, programOf, type Program, type Track } from "@/lib/school";
import { weeklyMinutes } from "@/lib/tuition";
import { forgetTuition } from "@/lib/session-cache";
import Batch, { type BatchDoc } from "@/models/Batch";
import JoinRequest from "@/models/JoinRequest";
import TestAttempt from "@/models/TestAttempt";
import TestRoom from "@/models/TestRoom";
import Tuition, { type TuitionDoc } from "@/models/Tuition";
import User from "@/models/User";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

async function find(id: string) {
  if (!isObjectId(id)) throw notFound("This tuition");
  const tuition = (await Tuition.findById(id)) as TuitionDoc | null;
  if (!tuition) throw notFound("This tuition");
  return tuition;
}

/** Everything about one tuition: its login, batches, teachers, students and tests. */
export const GET = route<Ctx>(async (req, { params }) => {
  await requireAdmin(req);
  const tuition = await find(params.id);
  const tid = tuition._id as Types.ObjectId;
  const [owner, people, batches, tests] = await Promise.all([
    User.findOne({ tuitionId: tid, role: "tuition" }).select("name email phone lastLoginAt deletionRequestedAt accountStatus invitationStatus invitedAt").lean<{ _id: Types.ObjectId; name: string; email: string; phone: string; lastLoginAt: Date | null; deletionRequestedAt?: Date | null; accountStatus?: string; invitationStatus?: string; invitedAt?: Date }>(),
    User.find({ tuitionId: tid, role: { $in: ["teacher", "student"] } })
      .select("name email phone role active lastLoginAt program track standard batchId subjects createdAt")
      .sort({ name: 1 })
      .lean<{ _id: Types.ObjectId; name: string; email: string; phone: string; role: string; active: boolean; lastLoginAt: Date | null; program?: Program; track?: Track; standard?: string; batchId?: Types.ObjectId | null; subjects: string[]; createdAt: Date }[]>(),
    Batch.find({ tuitionId: tid }).sort({ name: 1 }) as Promise<BatchDoc[]>,
    TestRoom.find({ tuitionId: tid }).select("title batchId questions opensAt closesAt createdAt").sort({ createdAt: -1 }).limit(50).lean<{ _id: Types.ObjectId; title: string; batchId: Types.ObjectId; questions: unknown[]; opensAt: Date; closesAt: Date | null; createdAt: Date }[]>(),
  ]);
  const [pendingTeachers, pendingStudents] = await Promise.all([
    JoinRequest.countDocuments({ tuitionId: tid, status: "pending", role: "teacher" }),
    JoinRequest.countDocuments({ tuitionId: tid, status: "pending", role: "student" }),
  ]);
  const submitted = await TestAttempt.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { testId: { $in: tests.map((t) => t._id) }, submittedAt: { $ne: null } } },
    { $group: { _id: "$testId", n: { $sum: 1 } } },
  ]);
  const programLabel = (p: { program?: Program; track?: Track }) => {
    const program = programOf(p);
    return program ? PROGRAM_INFO[program].label : null;
  };
  const batchName = (id?: Types.ObjectId | null) => (id ? batches.find((b) => String(b._id) === String(id))?.name ?? null : null);
  const teacherName = (id: Types.ObjectId) => people.find((p) => String(p._id) === String(id))?.name ?? "Removed teacher";

  return {
    tuition: { id: String(tid), ...profileOf(tuition), createdAt: tuition.createdAt },
    plan: planView(tuition),
    pending: { teachers: pendingTeachers, students: pendingStudents },
    login: owner
      ? {
          userId: String(owner._id),
          name: owner.name,
          email: owner.email,
          phone: owner.phone,
          lastLoginAt: owner.lastLoginAt,
          deletionRequestedAt: owner.deletionRequestedAt ?? null,
          /** false until the owner sets their password in the app. */
          setUp: owner.accountStatus !== "invited",
          welcomeEmail: owner.accountStatus === "invited" ? { status: owner.invitationStatus ?? null, sentAt: owner.invitedAt ?? null } : null,
        }
      : null,
    batches: batches.map((b) => ({
      id: String(b._id),
      name: b.name,
      track: b.track,
      program: PROGRAM_INFO[programOf(b)!].label,
      academicYear: b.academicYear ?? null,
      standard: b.standard ?? null,
      subjects: b.subjects,
      venue: b.venue,
      weeklyMinutes: weeklyMinutes(b.schedule),
      teachers: b.teachers.map((t) => `${teacherName(t.teacherId)} (${t.subject})`),
      students: people.filter((p) => p.role === "student" && String(p.batchId) === String(b._id)).length,
    })),
    teachers: people.filter((p) => p.role === "teacher").map((p) => ({ id: String(p._id), name: p.name, email: p.email, phone: p.phone, active: p.active, lastLoginAt: p.lastLoginAt, subjects: p.subjects })),
    students: people.filter((p) => p.role === "student").map((p) => ({ id: String(p._id), name: p.name, email: p.email, phone: p.phone, active: p.active, lastLoginAt: p.lastLoginAt, track: p.track ?? null, program: programLabel(p), standard: p.standard ?? null, batch: batchName(p.batchId) })),
    tests: tests.map((t) => ({
      id: String(t._id),
      title: t.title,
      batch: batchName(t.batchId),
      questions: t.questions.length,
      opensAt: t.opensAt,
      closesAt: t.closesAt,
      submitted: submitted.find((s) => String(s._id) === String(t._id))?.n ?? 0,
    })),
  };
});

/** The tuition's own details, as the console shows and edits them. */
const profileOf = (t: TuitionDoc) => ({
  name: t.name,
  address: t.address,
  phone: t.phone,
  email: t.email,
  active: t.active,
  city: t.city ?? "",
  state: t.state ?? "",
  pincode: t.pincode ?? "",
  website: t.website ?? "",
  gstin: t.gstin ?? "",
  programs: t.programs ?? [],
  expectedStudents: t.expectedStudents ?? null,
  expectedTeachers: t.expectedTeachers ?? null,
  source: t.source ?? null,
  notes: t.notes ?? "",
});

/**
 * Edits the tuition, or suspends it / lifts the suspension: any of its details
 * (lib/tuition-register.ts readTuitionProfile), adminName?, ownerPhone?, active?.
 * Suspended, nobody in it can log in or use the app, whatever its plan says.
 * The plan has its own route (./plan).
 */
export const PATCH = route<Ctx>(async (req, { params }) => {
  await requireAdmin(req);
  const tuition = await find(params.id);
  const body = await readJson(req);
  tuition.set(readTuitionProfile(body));
  if (body.active !== undefined) tuition.active = body.active === true;
  await tuition.save();
  await forgetTuition(tuition._id);
  // The owner's own name and mobile are separate from the tuition's.
  const owner: Record<string, string> = {};
  if (body.adminName !== undefined) owner.name = text(body, "adminName", { required: true, max: 100, label: "the admin's name" })!;
  if (body.ownerPhone !== undefined) owner.phone = text(body, "ownerPhone", { max: 20, label: "the owner's mobile" }) ?? "";
  if (Object.keys(owner).length) await User.updateOne({ tuitionId: tuition._id, role: "tuition" }, owner);
  return { tuition: { id: String(tuition._id), ...profileOf(tuition) }, plan: planView(tuition) };
});

/**
 * Permanently deletes the tuition and everything in it: { confirmName } must
 * match its name. Its teachers and students keep their accounts, without a tuition.
 * This is how an owner's in-app deletion request is completed.
 */
export const DELETE = route<Ctx>(async (req, { params }) => {
  await requireAdmin(req);
  const tuition = await find(params.id);
  const body = await readJson(req);
  if (typeof body.confirmName !== "string" || body.confirmName.trim().toLowerCase() !== tuition.name.trim().toLowerCase()) {
    throw badRequest("Type the tuition's name exactly to confirm.");
  }
  const result = await deleteTuition(tuition._id as Types.ObjectId);
  return { ok: true, ...result };
});
