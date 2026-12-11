import { Types } from "mongoose";
import { requireAdmin } from "@/lib/admin";
import { PEOPLE_FIELDS, peopleRows, type PersonDoc } from "@/lib/admin-people";
import { email, isObjectId, notFound, readJson, route, text } from "@/lib/http";
import { forgetSession } from "@/lib/session-cache";
import Batch from "@/models/Batch";
import PracticeAnswer from "@/models/PracticeAnswer";
import StudentEngagement from "@/models/StudentEngagement";
import TestAttempt from "@/models/TestAttempt";
import TestRoom from "@/models/TestRoom";
import User from "@/models/User";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

const pct = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 1000) / 10 : null);

/**
 * Everything about one person: contact details, tuition and batch, account
 * health, and for a student their test results, PYQ practice and streak; for a
 * teacher the batches they teach and the tests they set.
 */
export const GET = route<Ctx>(async (req, { params }) => {
  await requireAdmin(req);
  if (!isObjectId(params.id)) throw notFound("This person");
  const user = await User.findById(params.id)
    .select(`${PEOPLE_FIELDS} mustChangePassword invitationStatus invitedAt +failedLogins +pushTokens updatedAt`)
    .lean<PersonDoc & { mustChangePassword?: boolean; invitationStatus?: string; invitedAt?: Date; failedLogins?: number; pushTokens?: { platform: string; updatedAt: Date }[] }>();
  if (!user) throw notFound("This person");
  const [person] = await peopleRows([user]);
  const id = user._id as Types.ObjectId;

  const account = {
    emailVerified: !!user.emailVerified,
    mustChangePassword: !!user.mustChangePassword,
    invitationStatus: user.invitationStatus ?? null,
    invitedAt: user.invitedAt ?? null,
    failedLogins: user.failedLogins ?? 0,
    devices: (user.pushTokens ?? []).map((t) => ({ platform: t.platform || "phone", updatedAt: t.updatedAt })),
  };

  if (user.role === "student") {
    const [attempts, practice, engagement] = await Promise.all([
      TestAttempt.find({ studentId: id })
        .select("testId score maxScore correctCount wrongCount skippedCount startedAt submittedAt timeTakenSeconds endedReason")
        .sort({ startedAt: -1 })
        .limit(100)
        .lean<{ _id: Types.ObjectId; testId: Types.ObjectId; score: number; maxScore: number; correctCount: number; wrongCount: number; skippedCount: number; startedAt: Date; submittedAt: Date | null; timeTakenSeconds: number; endedReason: string | null }[]>(),
      PracticeAnswer.aggregate<{ _id: string; answered: number; correct: number; last: Date }>([
        { $match: { studentId: id } },
        { $group: { _id: "$subject", answered: { $sum: 1 }, correct: { $sum: { $cond: ["$correct", 1, 0] } }, last: { $max: "$answeredAt" } } },
        { $sort: { answered: -1 } },
      ]),
      StudentEngagement.findOne({ studentId: id }).select("totalXp level streak lastAnswerAt").lean<{ totalXp: number; level: number; streak: { current: number; longest: number }; lastAnswerAt: Date | null }>(),
    ]);
    const tests = await TestRoom.find({ _id: { $in: attempts.map((a) => a.testId) } }).select("title subject").lean<{ _id: Types.ObjectId; title: string; subject: string }[]>();
    const submitted = attempts.filter((a) => a.submittedAt);
    const scored = submitted.filter((a) => a.maxScore > 0);
    const answered = practice.reduce((n, p) => n + p.answered, 0);
    const correct = practice.reduce((n, p) => n + p.correct, 0);
    return {
      person,
      account,
      student: {
        tests: {
          taken: submitted.length,
          averagePercent: scored.length ? Math.round((scored.reduce((n, a) => n + a.score / a.maxScore, 0) / scored.length) * 1000) / 10 : null,
          attempts: attempts.map((a) => {
            const t = tests.find((x) => String(x._id) === String(a.testId));
            return {
              id: String(a._id),
              title: t?.title ?? "Deleted test",
              subject: t?.subject ?? "",
              score: a.score,
              maxScore: a.maxScore,
              percent: pct(a.score, a.maxScore),
              correct: a.correctCount,
              wrong: a.wrongCount,
              skipped: a.skippedCount,
              minutes: Math.round((a.timeTakenSeconds ?? 0) / 60),
              startedAt: a.startedAt,
              submittedAt: a.submittedAt,
              endedForViolation: a.endedReason === "violation",
            };
          }),
        },
        practice: {
          answered,
          accuracy: pct(correct, answered),
          last: practice.reduce<Date | null>((d, p) => (!d || p.last > d ? p.last : d), null),
          bySubject: practice.map((p) => ({ subject: p._id || "Other", answered: p.answered, accuracy: pct(p.correct, p.answered) })),
        },
        engagement: engagement
          ? { xp: engagement.totalXp, level: engagement.level, streak: engagement.streak?.current ?? 0, longestStreak: engagement.streak?.longest ?? 0, lastAnswerAt: engagement.lastAnswerAt }
          : null,
      },
    };
  }

  if (user.role === "teacher" || user.role === "tuition") {
    const [batches, tests] = await Promise.all([
      Batch.find({ "teachers.teacherId": id }).select("name teachers").lean<{ _id: Types.ObjectId; name: string; teachers: { teacherId: Types.ObjectId; subject: string }[] }[]>(),
      TestRoom.find({ teacherId: id }).select("title subject batchId opensAt questions").sort({ opensAt: -1 }).limit(50).lean<{ _id: Types.ObjectId; title: string; subject: string; batchId: Types.ObjectId; opensAt: Date; questions: unknown[] }[]>(),
    ]);
    const counts = await TestAttempt.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $match: { testId: { $in: tests.map((t) => t._id) }, submittedAt: { $ne: null } } },
      { $group: { _id: "$testId", n: { $sum: 1 } } },
    ]);
    const batchNames = await Batch.find({ _id: { $in: tests.map((t) => t.batchId) } }).select("name").lean<{ _id: Types.ObjectId; name: string }[]>();
    return {
      person,
      account,
      teacher: {
        batches: batches.map((b) => ({ id: String(b._id), name: b.name, subjects: b.teachers.filter((t) => String(t.teacherId) === String(id)).map((t) => t.subject) })),
        tests: tests.map((t) => ({
          id: String(t._id),
          title: t.title,
          subject: t.subject,
          batch: batchNames.find((b) => String(b._id) === String(t.batchId))?.name ?? null,
          opensAt: t.opensAt,
          questions: t.questions.length,
          submitted: counts.find((c) => String(c._id) === String(t._id))?.n ?? 0,
        })),
      },
    };
  }

  return { person, account };
});

/**
 * Edits a person's contact details or turns their login off/on:
 * { name?, email?, phone?, parentPhone?, active? }. Turning it off logs them out everywhere.
 */
export const PATCH = route<Ctx>(async (req, { params }) => {
  await requireAdmin(req);
  if (!isObjectId(params.id)) throw notFound("This user");
  const user = await User.findById(params.id);
  if (!user) throw notFound("This user");
  const body = await readJson(req);
  if (body.name !== undefined) user.name = text(body, "name", { required: true, max: 100, label: "a name" })!;
  if (body.email !== undefined) user.email = email(body);
  if (body.phone !== undefined) user.phone = text(body, "phone", { max: 20 }) ?? "";
  if (body.parentPhone !== undefined) user.parentPhone = text(body, "parentPhone", { max: 20 }) ?? "";
  if (body.active !== undefined) {
    user.active = body.active === true;
    if (!user.active) user.tokenVersion += 1;
  }
  await user.save();
  await forgetSession(user._id);
  return { ok: true, active: user.active };
});
