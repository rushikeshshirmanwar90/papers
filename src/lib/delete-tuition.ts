import { Types } from "mongoose";
import { forgetSession, forgetTuition } from "@/lib/session-cache";
import Announcement from "@/models/Announcement";
import Batch from "@/models/Batch";
import BatchInvite from "@/models/BatchInvite";
import ChapterWeightage from "@/models/ChapterWeightage";
import DailyActivity from "@/models/DailyActivity";
import LeagueScore from "@/models/LeagueScore";
import LearnCheck from "@/models/LearnCheck";
import InstituteLogo from "@/models/InstituteLogo";
import JoinRequest from "@/models/JoinRequest";
import PracticeAnswer from "@/models/PracticeAnswer";
import ReelProfile from "@/models/ReelProfile";
import ReelServe from "@/models/ReelServe";
import SelfAssessment from "@/models/SelfAssessment";
import StudentEngagement from "@/models/StudentEngagement";
import SyllabusProgress from "@/models/SyllabusProgress";
import TestAttempt from "@/models/TestAttempt";
import TestRoom from "@/models/TestRoom";
import TimetableEntry from "@/models/TimetableEntry";
import Tuition from "@/models/Tuition";
import User from "@/models/User";
import XpEvent from "@/models/XpEvent";

/**
 * Permanently deletes a tuition: its owner's login and everything recorded in
 * it (batches, timetable, tests and their attempts, announcements, codes,
 * requests, logo, and its students' practice, XP and streaks there). Its
 * teachers and students keep their own accounts and leave it, as when a
 * tuition removes them, so they can join another tuition.
 */
export async function deleteTuition(tuitionId: Types.ObjectId) {
  const scoped = { tuitionId };
  // Everyone whose cached session (session-cache.ts) this changes: members leave, the owner is deleted.
  const affected = await User.find(scoped).select("_id").lean<{ _id: Types.ObjectId }[]>();
  const [members] = await Promise.all([
    User.updateMany(
      { tuitionId, role: { $in: ["teacher", "student"] } },
      { role: null, tuitionId: null, batchId: null, subjects: [], program: null, track: null, standard: null }
    ),
    User.deleteMany({ tuitionId, role: "tuition" }),
    Batch.deleteMany(scoped),
    BatchInvite.deleteMany(scoped),
    ChapterWeightage.deleteMany(scoped),
    InstituteLogo.deleteMany(scoped),
    SyllabusProgress.deleteMany(scoped),
    TimetableEntry.deleteMany(scoped),
    Announcement.deleteMany(scoped),
    JoinRequest.deleteMany(scoped),
    TestRoom.deleteMany(scoped),
    TestAttempt.deleteMany(scoped),
    PracticeAnswer.deleteMany(scoped),
    SelfAssessment.deleteMany(scoped),
    DailyActivity.deleteMany(scoped),
    XpEvent.deleteMany(scoped),
    StudentEngagement.deleteMany(scoped),
    LeagueScore.deleteMany(scoped),
    LearnCheck.deleteMany(scoped),
    ReelProfile.deleteMany(scoped),
    ReelServe.deleteMany(scoped),
  ]);
  await Tuition.deleteOne({ _id: tuitionId });
  await Promise.all([forgetTuition(tuitionId), forgetSession(...affected.map((u) => u._id))]);
  return { membersReleased: members.modifiedCount };
}
