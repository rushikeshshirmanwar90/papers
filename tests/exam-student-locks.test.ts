// Step 5b (EXAM_LOCKING_DESIGN.md): student actions hold only their own
// attempt (withStudentLock); teacher actions hold the room and first wait for
// the student actions already running (withTestLock). The guarantees G1-G8 of
// the design note, raced on standalone MongoDB (the production setup) with
// EXAM_STUDENT_LOCKS=true.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { Types } from "mongoose";

const MIN = 60_000;
let mongod: MongoMemoryServer;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    attempts: await import("@/lib/attempts"),
    control: await import("@/lib/attempt-control"),
    completion: await import("@/lib/test-completion"),
    lock: await import("@/lib/test-lock"),
    content: await import("@/lib/test-content"),
    TestRoom: (await import("@/models/TestRoom")).default,
    TestAttempt: (await import("@/models/TestAttempt")).default,
    ExamHold: (await import("@/models/ExamHold")).default,
  };
}

const tuitionId = new Types.ObjectId();
const teacherId = new Types.ObjectId();
const batchId = new Types.ObjectId();
const QUESTIONS = Array.from({ length: 10 }, (_, i) => ({ subject: "Physics", correctAnswer: "ABCD"[i % 4], questionText: `Q${i}`, optionA: "1", optionB: "2", optionC: "3", optionD: "4", explanation: "" }));
const teacher = { role: "tuition", tuitionId: String(tuitionId), userId: String(teacherId), user: { _id: teacherId } } as never;
const student = (id: Types.ObjectId) => ({ role: "student", tuitionId: String(tuitionId), userId: String(id), user: { _id: id, batchId, active: true, accountStatus: "active" } }) as never;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function room({ opensIn = -HOUR(), closesIn = HOUR(), durationMinutes = 60 } = {}) {
  return m.TestRoom.create({
    tuitionId, batchId, teacherId, title: "Locks", subject: "Physics", questions: QUESTIONS, marksPerQuestion: 4, negativeMarks: 1,
    durationMinutes, opensAt: new Date(Date.now() + opensIn), closesAt: new Date(Date.now() + closesIn),
  });
}
function HOUR() {
  return 60 * MIN;
}
/** Unsubmitted attempts of `n` new students, started `startedAgo` ms ago. */
async function attempts(testId: unknown, n: number, startedAgo = MIN) {
  return Promise.all(Array.from({ length: n }, () => m.TestAttempt.create({
    tuitionId, testId, batchId, studentId: new Types.ObjectId(), startedAt: new Date(Date.now() - startedAgo), maxScore: 40, versionedAnswers: false, answers: [],
  })));
}
const reload = (id: unknown) => m.TestRoom.findById(id) as never;
const fresh = (id: unknown) => m.TestAttempt.findById(id).lean<{ submittedAt?: Date | null; answers: { index: number; selected: string | null; version?: number }[]; score?: number; individualDeadline?: Date }>();
const scoreOf = (answers: { index: number; selected: string | null }[]) =>
  answers.reduce((s, a) => s + (a.selected === null ? 0 : a.selected === QUESTIONS[a.index].correctAnswer ? 4 : -1), 0);

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "exam_student_locks_test";
  process.env.EXAM_STUDENT_LOCKS = "true";
  m = await load();
  await (await import("@/lib/db")).connectDB();
  await m.ExamHold.init();
});

after(async () => {
  delete process.env.EXAM_STUDENT_LOCKS;
  await (await import("mongoose")).default.disconnect();
  await mongod.stop();
});

describe("the two-level lock", () => {
  test("different students run side by side; one student, one at a time; a teacher alone", async () => {
    const r = await room();
    const ids = Array.from({ length: 12 }, () => new Types.ObjectId());
    let students = 0, most = 0, teacherIn = false, overlap = false;
    const perStudent = new Map<string, number>();
    const act = (id: Types.ObjectId) => m.lock.withStudentLock(r, id, async () => {
      if (teacherIn) overlap = true;
      students += 1; most = Math.max(most, students);
      perStudent.set(String(id), (perStudent.get(String(id)) ?? 0) + 1);
      assert.equal(perStudent.get(String(id)), 1, "one action per student at a time");
      await sleep(40);
      perStudent.set(String(id), perStudent.get(String(id))! - 1);
      students -= 1;
    });
    const teacherAct = async () => {
      await sleep(15);
      await m.lock.withTestLock(r, async () => {
        if (students) overlap = true;
        teacherIn = true;
        await sleep(60);
        teacherIn = false;
      });
    };
    await Promise.all([...ids.flatMap((id) => [act(id), act(id)]), teacherAct(), teacherAct()]);
    assert.ok(most > 1, `students ran in parallel (at most ${most} at once)`);
    assert.equal(overlap, false, "no student action ran while a teacher action did");
    assert.equal(await m.ExamHold.countDocuments({ testId: r._id }), 0, "every hold given back");
  });

  test("off (EXAM_STUDENT_LOCKS unset): students queue on the room as before", async () => {
    delete process.env.EXAM_STUDENT_LOCKS;
    try {
      const r = await room();
      let inside = 0, most = 0;
      await Promise.all(Array.from({ length: 6 }, () => m.lock.withStudentLock(r, new Types.ObjectId(), async () => {
        inside += 1; most = Math.max(most, inside); await sleep(10); inside -= 1;
      })));
      assert.equal(most, 1);
    } finally {
      process.env.EXAM_STUDENT_LOCKS = "true";
    }
  });
});

describe("guarantees (EXAM_LOCKING_DESIGN.md §3)", () => {
  test("G1/G2: End Test while 40 students save and submit: all scored, nothing lands after", async () => {
    const r = await room();
    const list = await attempts(r._id, 40);
    let ended = 0;
    const work = list.map(async (a, i) => {
      const accepted: number[] = [];
      for (let k = 0; k < 6; k++) {
        const ok = await m.attempts.saveAnswers(await reload(r._id), a, [{ index: k, selected: "ABCD"[(i + k) % 4] }]).then(() => true, () => false);
        if (ok) accepted.push(Date.now());
        await sleep(3);
      }
      if (i % 3 === 0) await m.attempts.submitAnswers(await reload(r._id), a, {}).catch(() => {});
      return accepted;
    });
    await sleep(30);
    await m.control.endTest(await reload(r._id));
    ended = Date.now();
    const accepted = (await Promise.all(work)).flat();
    assert.ok(accepted.every((t) => t <= ended), "no save accepted after End Test returned");
    for (const a of list) {
      const saved = (await fresh(a._id))!;
      assert.ok(saved.submittedAt, "scored");
      assert.equal(saved.score, scoreOf(saved.answers), "the score is of the saved answers");
    }
    // And later saves change nothing.
    const before = JSON.stringify((await fresh(list[0]._id))!.answers);
    await m.attempts.saveAnswers(await reload(r._id), list[0], [{ index: 9, selected: "A" }]).catch(() => {});
    assert.equal(JSON.stringify((await fresh(list[0]._id))!.answers), before);
  });

  test("G3: an extension racing expiry: extended and running, or ended and refused, never both", async () => {
    for (let round = 0; round < 8; round++) {
      const r = await room({ durationMinutes: 1 });
      const [a] = await attempts(r._id, 1, MIN - 150); // 150 ms left
      const expiry = (async () => {
        for (let k = 0; k < 10; k++) {
          await m.attempts.currentAttempt(await reload(r._id), student(a.studentId));
          await sleep(20);
        }
      })();
      await sleep(100 + round * 10);
      const extended = await m.control.controlAttempt(await reload(r._id), teacher, { action: "extend", studentId: String(a.studentId), requestId: `extend-race-${round}-0123456`, minutes: 10 }).then(() => true, () => false);
      await expiry;
      const saved = (await fresh(a._id))!;
      if (extended) assert.ok(!saved.submittedAt && saved.individualDeadline!.getTime() > Date.now() + 5 * MIN, `round ${round}: extended, so running`);
      else assert.ok(saved.submittedAt, `round ${round}: refused, so it had ended`);
    }
  });

  test("G4: one student's saves at once: one order, no answer lost", async () => {
    const r = await room();
    const [a] = await attempts(r._id, 1);
    const current = await reload(r._id);
    await Promise.all(QUESTIONS.map((_, i) => m.attempts.saveAnswers(current, a, [{ index: i, selected: "A" }])));
    const saved = (await fresh(a._id))!;
    assert.equal(saved.answers.filter((x) => x.selected === "A").length, QUESTIONS.length, "all 10 saved");
    assert.ok(saved.answers.every((x) => x.version === 1));
  });

  test("G5: no release while an extended student can still write", async () => {
    const r = await room({ opensIn: -2 * HOUR(), closesIn: -1000 });
    const [a] = await attempts(r._id, 1, 30 * MIN);
    await m.TestAttempt.updateOne({ _id: a._id }, { individualDeadline: new Date(Date.now() + 10 * MIN) });
    let stop = false;
    let last: string | null = null;
    const saving = (async () => {
      for (let k = 0; !stop; k++) {
        const pick = "ABCD"[k % 4];
        if (await m.attempts.saveAnswers(await reload(r._id), a, [{ index: 0, selected: pick }]).then(() => true, () => false)) last = pick;
        await sleep(5);
      }
    })();
    for (let k = 0; k < 10; k++) assert.equal(await m.completion.completionReleased(await reload(r._id)), false, "not while they can write");
    stop = true;
    await saving;
    await m.attempts.submitAnswers(await reload(r._id), a, {});
    assert.equal(await m.completion.completionReleased(await reload(r._id)), true);
    assert.equal((await fresh(a._id))!.answers.find((x) => x.index === 0)?.selected, last, "their last accepted save counts");
  });

  test("G6: starts racing End Test: no attempt is left open", async () => {
    const r = await room({ closesIn: 2 * HOUR() }); // time to start the 60 minutes
    const ids = Array.from({ length: 30 }, () => new Types.ObjectId());
    const starts = ids.map(async (id, i) => {
      await sleep(i);
      return m.attempts.startAttempt(await reload(r._id), student(id)).then(() => "started", (e: Error) => e.message);
    });
    await sleep(12);
    await m.control.endTest(await reload(r._id));
    const outcomes = await Promise.all(starts);
    assert.equal(await m.TestAttempt.countDocuments({ testId: r._id, submittedAt: null }), 0, "every attempt scored by End Test");
    assert.ok(outcomes.every((o) => o === "started" || /closed/.test(o)), outcomes.join(", "));
  });

  test("G8: a hold left by a crash stops counting after it expires", async () => {
    const r = await room();
    const [a] = await attempts(r._id, 1);
    await m.ExamHold.create({ _id: `${r._id}:${a.studentId}`, testId: r._id, until: new Date(Date.now() + 700), token: "crashed" });
    const t0 = Date.now();
    await m.control.endTest(await reload(r._id));
    const waited = Date.now() - t0;
    assert.ok(waited >= 500 && waited < 5000, `End Test waited for the stale hold (${waited} ms)`);
    assert.ok((await fresh(a._id))!.submittedAt);
  });

  test("questions come from the cache once the test is open, the same as the document's", async () => {
    m.content.forgetQuestions();
    const r = await room();
    const questions = await m.content.questionsOf(r);
    assert.equal(questions.length, QUESTIONS.length);
    assert.equal(questions[3].correctAnswer, "D");
    assert.equal(questions[3].answerType, "MCQ", "defaults applied");
    await m.TestRoom.updateOne({ _id: r._id }, { $set: { "questions.3.correctAnswer": "A" } });
    assert.equal((await m.content.questionsOf(r))[3].correctAnswer, "D", "kept after opening");
    const later = await room({ opensIn: HOUR(), closesIn: 2 * HOUR() });
    await m.content.questionsOf(later);
    await m.TestRoom.updateOne({ _id: later._id }, { $set: { "questions.0.questionText": "edited" } });
    assert.equal((await m.content.questionsOf(later))[0].questionText, "edited", "not kept before opening");
  });
});

