import { requireUser } from "@/lib/auth";
import { studentOf } from "@/lib/engagement/award";
import { priorPractice, practiceEngagement } from "@/lib/engagement/rules";
import { learnCheckAnswer } from "@/lib/engagement/learn-check";
import { HttpError, isObjectId, notFound, readJson, route } from "@/lib/http";
import { cleanAnswer, isCorrect } from "@/lib/marking";
import { practiceBankOf, pyqBankFilter } from "@/lib/pyq";
import { schoolSubjectOf } from "@/lib/topic-stats";
import PracticeAnswer from "@/models/PracticeAnswer";
import Question from "@/models/Question";

export const dynamic = "force-dynamic";

/**
 * Checks a practice answer: { questionId, selected }. Returns whether it's
 * right, the answer and the solution; a student's answer is kept for their
 * strong and weak topics and topic practice (one record per student and
 * question: the latest try counts, so sending the same answer again changes
 * nothing). `saved` says whether it was kept. Only past-year questions of the
 * user's program's bank can be checked (none for programs without a bank);
 * the student is always the one logged in. `learningCell` (optional): sent from a Learn page's
 * "Check yourself"; counts toward that topic's Learn & check once its explanation was opened today.
 */
export const POST = route(async (req) => {
  const session = await requireUser(req);
  const body = await readJson(req);
  const bank = practiceBankOf(session.user);
  if (!bank || !isObjectId(body.questionId)) throw notFound("This question");
  const q = await Question.findOne({ _id: body.questionId, ...pyqBankFilter(bank) })
    .select("subject standard chapter topic difficulty calibration answerType correctAnswer explanation explanationDiagramUrls")
    .lean<{ _id: unknown; subject: string; standard: string; chapter: string; topic: string; difficulty?: string; calibration?: { difficulty?: string; calibrated?: boolean } | null; answerType: string; correctAnswer: string; explanation: string; explanationDiagramUrls: string[] }>();
  if (!q) throw notFound("This question");

  const selected = cleanAnswer(q, body.selected);
  if (selected === null) throw new HttpError(400, q.answerType === "Numerical" ? "Enter your answer." : "Pick an option.");
  const correct = isCorrect(q, selected);
  if (correct === null) throw new HttpError(400, "This question has no answer key to check against.");

  const saved = session.role === "student";
  // Read before the save overwrites it: tells a first try from a fixed mistake (engagement only).
  const prev = saved ? await priorPractice(session.user._id, body.questionId) : undefined;
  if (saved) {
    await PracticeAnswer.updateOne(
      { studentId: session.user._id, questionId: body.questionId },
      {
        $set: {
          tuitionId: session.tuitionId,
          subject: schoolSubjectOf(q.subject),
          standard: q.standard,
          chapter: q.chapter,
          topic: q.topic,
          selected,
          correct,
          answeredAt: new Date(),
        },
      },
      { upsert: true }
    );
  }
  // XP only after the answer is saved; never throws (null when gamification fails).
  const engagement = saved ? await practiceEngagement(studentOf(session), q, { correct, prev }) : undefined;
  const cell = typeof body.learningCell === "string" && body.learningCell.length <= 2000 ? body.learningCell : null;
  const learnCheck = saved && cell ? await learnCheckAnswer(studentOf(session), cell, q) : null;
  return {
    correct, selected, saved, correctAnswer: q.correctAnswer, explanation: q.explanation, explanationDiagramUrls: q.explanationDiagramUrls ?? [],
    ...(saved ? { engagement } : {}),
    ...(learnCheck ? { learnCheck } : {}),
  };
});
