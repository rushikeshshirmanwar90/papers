import { Types } from "mongoose";
import { NextResponse } from "next/server";
import { csvCell, PEOPLE_FIELDS, peopleFilter, peopleRows, type PersonDoc } from "@/lib/admin-people";
import PracticeAnswer from "@/models/PracticeAnswer";
import StudentEngagement from "@/models/StudentEngagement";
import TestAttempt from "@/models/TestAttempt";
import User from "@/models/User";

// The people list as a CSV file, for the admin console (whole network) and the
// tuition console (that tuition only: the caller sets tuitionId).

const MAX_ROWS = 20000;
const ROLE_LABEL: Record<string, string> = { tuition: "Tuition owner", teacher: "Teacher", student: "Student" };
const INVITE_LABEL: Record<string, string> = { pending_send: "Sending", sent: "Sent", send_failed: "Failed" };
const date = (d: Date | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : "");
const pct = (n: number | null | undefined) => (n === null || n === undefined ? "" : `${Math.round(n * 1000) / 10}%`);

/** Each student's tests, PYQ practice and streak, keyed by id. */
async function studentStats(ids: Types.ObjectId[]) {
  const [tests, practice, engagement] = await Promise.all([
    TestAttempt.aggregate<{ _id: Types.ObjectId; taken: number; avg: number | null; best: number | null; last: Date | null }>([
      { $match: { studentId: { $in: ids }, submittedAt: { $ne: null } } },
      { $project: { studentId: 1, submittedAt: 1, ratio: { $cond: [{ $gt: ["$maxScore", 0] }, { $divide: ["$score", "$maxScore"] }, null] } } },
      { $group: { _id: "$studentId", taken: { $sum: 1 }, avg: { $avg: "$ratio" }, best: { $max: "$ratio" }, last: { $max: "$submittedAt" } } },
    ]),
    PracticeAnswer.aggregate<{ _id: Types.ObjectId; answered: number; correct: number; last: Date | null }>([
      { $match: { studentId: { $in: ids } } },
      { $group: { _id: "$studentId", answered: { $sum: 1 }, correct: { $sum: { $cond: ["$correct", 1, 0] } }, last: { $max: "$answeredAt" } } },
    ]),
    StudentEngagement.find({ studentId: { $in: ids } }).select("studentId totalXp level streak").lean<{ studentId: Types.ObjectId; totalXp: number; level: number; streak?: { current: number; longest: number } }[]>(),
  ]);
  return {
    tests: new Map(tests.map((t) => [String(t._id), t])),
    practice: new Map(practice.map((p) => [String(p._id), p])),
    engagement: new Map(engagement.map((e) => [String(e.studentId), e])),
  };
}

/**
 * The people list as a CSV file (opens in Excel or Google Sheets), with the
 * same filters as /api/admin/users. Sorted by tuition, then name. Students
 * also get their tests, PYQ practice and streak.
 */
export async function peopleCsv(params: URLSearchParams): Promise<NextResponse> {
  const users = await User.find(peopleFilter(params))
    .select(`${PEOPLE_FIELDS} invitationStatus`)
    .sort({ tuitionId: 1, name: 1 })
    .limit(MAX_ROWS)
    .lean<(PersonDoc & { invitationStatus?: string })[]>();
  const rows = await peopleRows(users);
  const withStudents = users.some((u) => u.role === "student");
  const stats = withStudents ? await studentStats(users.filter((u) => u.role === "student").map((u) => u._id)) : null;

  const head = [
    "Name",
    "Role",
    "Email",
    "Email verified",
    "Phone",
    "Parent's phone",
    "Tuition",
    "Batch",
    "Program",
    "Class",
    "Subjects",
    "Login",
    "Account",
    "Invite email",
    "Last login",
    "Joined",
    ...(stats ? ["Tests taken", "Average score", "Best score", "Last test", "PYQs practised", "Practice accuracy", "Last practice", "XP", "Level", "Current streak (days)", "Longest streak (days)"] : []),
  ];
  const lines = rows.map((p, i) => {
    const s = stats && p.role === "student" ? { t: stats.tests.get(p.id), pr: stats.practice.get(p.id), e: stats.engagement.get(p.id) } : null;
    return [
      p.name,
      p.role ? ROLE_LABEL[p.role] : "No role",
      p.email,
      p.emailVerified ? "Yes" : "No",
      p.phone,
      p.parentPhone,
      p.tuition?.name ?? "",
      p.batch ?? "",
      p.program ?? "",
      p.standard ?? "",
      p.subjects.join(" / "),
      p.locked ? "Locked out" : p.active ? "On" : "Off",
      p.invited ? "Not activated" : "Activated",
      INVITE_LABEL[users[i].invitationStatus ?? ""] ?? "",
      date(p.lastLoginAt),
      date(p.createdAt),
      ...(stats
        ? s
          ? [
              s.t?.taken ?? 0,
              pct(s.t?.avg),
              pct(s.t?.best),
              date(s.t?.last),
              s.pr?.answered ?? 0,
              s.pr?.answered ? pct(s.pr.correct / s.pr.answered) : "",
              date(s.pr?.last),
              s.e?.totalXp ?? 0,
              s.e?.level ?? "",
              s.e?.streak?.current ?? 0,
              s.e?.streak?.longest ?? 0,
            ]
          : Array(11).fill("")
        : []),
    ]
      .map(csvCell)
      .join(",");
  });
  // The BOM lets Excel read names in any script (Devanagari, etc.) correctly.
  const body = "﻿" + [head.join(","), ...lines].join("\r\n");
  const role = params.get("role");
  const name = `quest-${role === "student" ? "students" : role === "teacher" ? "teachers" : "people"}-${new Date().toISOString().slice(0, 10)}.csv`;
  return new NextResponse(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    },
  });
}
