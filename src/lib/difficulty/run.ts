import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import { calibratable, calibrate, type Band, type Calibration } from "@/lib/difficulty/calibrate";
import { collectFirstTries } from "@/lib/difficulty/evidence";

// Calibrates every bank question that has first-try answers, and reports what would change.
// `write: false` (the default) only reads. With `write`, each changed result is stored as
// Question.calibration; nothing else on the question changes, and the label stays as it is.

export interface Moved {
  id: string;
  subject: string;
  standard: string;
  chapter: string;
  topic: string;
  label: Band;
  to: Band;
  answers: number;
  rawRate: number;
  solveRate: number;
}

export interface CalibrationReport {
  /** Questions with any first-try answer. */
  withAnswers: number;
  /** Of those, with enough answers to be calibrated. */
  calibrated: number;
  /** Calibrated questions whose band differs from the bank's label, by "Label→Band". */
  moves: Record<string, number>;
  /** The same, per subject. */
  bySubject: Record<string, { calibrated: number; moved: number }>;
  moved: Moved[];
  /** Results stored (0 unless write). */
  written: number;
}

type QuestionRow = { _id: ObjectId; difficulty?: string; answerType?: string; subject?: string; standard?: string; chapter?: string; topic?: string; calibration?: Calibration | null };
const band = (label?: string | null): Band => (label === "Easy" || label === "Hard" ? label : "Medium");
const same = (a: Calibration | null | undefined, b: Calibration) =>
  !!a && a.difficulty === b.difficulty && a.answers === b.answers && a.solveRate === b.solveRate && a.calibrated === b.calibrated && a.version === b.version;

export async function calibrateAll(db: Db, { write = false, at = new Date() }: { write?: boolean; at?: Date } = {}): Promise<CalibrationReport> {
  const tallies = await collectFirstTries(db);
  const ids = [...tallies.keys()].filter((id) => ObjectId.isValid(id));
  const report: CalibrationReport = { withAnswers: 0, calibrated: 0, moves: {}, bySubject: {}, moved: [], written: 0 };
  const ops: AnyBulkWriteOperation[] = [];

  for (let i = 0; i < ids.length; i += 1000) {
    const rows = db.collection<QuestionRow>("questions").find(
      { _id: { $in: ids.slice(i, i + 1000).map((id) => new ObjectId(id)) } },
      { projection: { difficulty: 1, answerType: 1, subject: 1, standard: 1, chapter: 1, topic: 1, calibration: 1 } }
    );
    for await (const q of rows) {
      if (!calibratable(q.answerType)) continue;
      const t = tallies.get(String(q._id))!;
      const result = calibrate({ right: t.right, answers: t.answers, answerType: q.answerType, label: q.difficulty, previous: q.calibration?.calibrated ? q.calibration.difficulty : null });
      report.withAnswers++;
      const subject = q.subject || "(none)";
      if (result.calibrated) {
        report.calibrated++;
        const s = (report.bySubject[subject] ??= { calibrated: 0, moved: 0 });
        s.calibrated++;
        const label = band(q.difficulty);
        if (result.difficulty !== label) {
          s.moved++;
          const key = `${label}→${result.difficulty}`;
          report.moves[key] = (report.moves[key] ?? 0) + 1;
          report.moved.push({ id: String(q._id), subject, standard: q.standard ?? "", chapter: q.chapter ?? "", topic: q.topic ?? "", label, to: result.difficulty, answers: result.answers, rawRate: result.rawRate, solveRate: result.solveRate });
        }
      }
      if (write && !same(q.calibration, result)) ops.push({ updateOne: { filter: { _id: q._id }, update: { $set: { calibration: { ...result, at } } } } });
    }
  }
  if (ops.length) {
    for (let i = 0; i < ops.length; i += 1000) await db.collection("questions").bulkWrite(ops.slice(i, i + 1000), { ordered: false });
    report.written = ops.length;
  }
  report.moved.sort((a, b) => a.subject.localeCompare(b.subject) || a.chapter.localeCompare(b.chapter) || b.answers - a.answers);
  return report;
}
