import { ObjectId, type Db } from "mongodb";

// First-try answers per bank question, for calibrate.ts. Read-only; only counts leave the database
// (no student is identified). Three sources, all tuitions together (the bank is shared):
//   - practice first tries: the XP ledger's practice.correct / practice.wrong entries (the practice
//     record itself keeps only the latest answer). Left out: answers the speed guard zeroed (v2 marks
//     them; for v1 entries, 0 XP is ambiguous — guard or daily cap — so those are left out too).
//   - self-assessments: each submitted assessment's answered questions, through the copy's sourceId.
//   - tests: each submitted attempt's answered questions, through the test question's sourceId.

export interface Tally {
  right: number;
  answers: number;
}

const add = (into: Map<string, Tally>, id: unknown, right: number, answers: number) => {
  if (!id) return;
  const key = String(id);
  const t = into.get(key) ?? { right: 0, answers: 0 };
  t.right += right;
  t.answers += answers;
  into.set(key, t);
};

const answered = { $and: [{ $ne: ["$a.selected", null] }, { $ne: ["$a.selected", ""] }, { $eq: [{ $type: "$a.correct" }, "bool"] }] };
const OPTS = { allowDiskUse: true, maxTimeMS: 120_000 };

export async function collectFirstTries(db: Db): Promise<Map<string, Tally>> {
  const out = new Map<string, Tally>();

  const practice = db.collection("xpevents").aggregate<{ _id: string; right: number; answers: number }>(
    [
      {
        $match: {
          kind: { $in: ["practice.correct", "practice.wrong"] },
          "breakdown.speedGuard": { $ne: true },
          $or: [{ rulesVersion: 2 }, { xp: { $gt: 0 } }],
        },
      },
      { $group: { _id: "$meta.questionId", right: { $sum: { $cond: [{ $eq: ["$kind", "practice.correct"] }, 1, 0] } }, answers: { $sum: 1 } } },
    ],
    OPTS
  );
  for await (const r of practice) add(out, r._id, r.right, r.answers);

  const self = db.collection("selfassessments").aggregate<{ _id: ObjectId | null; right: number; answers: number }>(
    [
      { $match: { submittedAt: { $type: "date" } } },
      { $project: { answers: 1, sources: "$questions.sourceId" } },
      { $unwind: "$answers" },
      { $project: { a: "$answers", source: { $arrayElemAt: ["$sources", "$answers.index"] } } },
      { $match: { $expr: answered } },
      { $group: { _id: "$source", right: { $sum: { $cond: ["$a.correct", 1, 0] } }, answers: { $sum: 1 } } },
    ],
    OPTS
  );
  for await (const r of self) add(out, r._id, r.right, r.answers);

  // Tests: tally by (test, question index) first, then map indexes to bank questions per test.
  const byTest = new Map<string, Map<number, Tally>>();
  const attempts = db.collection("testattempts").aggregate<{ _id: { test: ObjectId; index: number }; right: number; answers: number }>(
    [
      { $match: { submittedAt: { $type: "date" } } },
      { $project: { testId: 1, a: "$answers" } },
      { $unwind: "$a" },
      { $match: { $expr: answered } },
      { $group: { _id: { test: "$testId", index: "$a.index" }, right: { $sum: { $cond: ["$a.correct", 1, 0] } }, answers: { $sum: 1 } } },
    ],
    OPTS
  );
  for await (const r of attempts) {
    const test = String(r._id.test);
    if (!byTest.has(test)) byTest.set(test, new Map());
    byTest.get(test)!.set(r._id.index, { right: r.right, answers: r.answers });
  }
  const ids = [...byTest.keys()];
  for (let i = 0; i < ids.length; i += 200) {
    const rooms = db.collection("testrooms").find(
      { _id: { $in: ids.slice(i, i + 200).map((id) => new ObjectId(id)) } },
      { projection: { "questions.sourceId": 1 } }
    );
    for await (const room of rooms) {
      const tallies = byTest.get(String(room._id))!;
      (room.questions ?? []).forEach((q: { sourceId?: ObjectId | null }, index: number) => {
        const t = tallies.get(index);
        if (t) add(out, q.sourceId, t.right, t.answers);
      });
    }
  }
  return out;
}
