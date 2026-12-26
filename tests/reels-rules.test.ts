// Question Reels, the pure rules: XP for each outcome, question ratings from the solve rate or the
// label, the rating windows as Mongo filters, the Elo-style rating moves, the aim (about a 70%
// chance), the 10-reel mix, spaced mistakes, subject weights, the server's clock and the night rest.
// Run with: npm test
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  REELS,
  clockOf,
  dueAfterMs,
  expectedScore,
  isDue,
  isFast,
  isNight,
  planFrom,
  questionRating,
  rateAnswer,
  ratingFilter,
  reelXp,
  reelsOpenAt,
  slotKind,
  standardOf,
  standardsFor,
  startRating,
  subjectWeight,
  targetRating,
  weightedOrder,
  windowsAround,
  xpTable,
} from "@/lib/reels/rules";

const DAY = 86_400_000;

describe("reels XP", () => {
  test("right +10 · +15 · +20 with 5 more within 20 s; wrong and timed out half of it, taken away; skipped −2", () => {
    assert.equal(reelXp("Easy", "right"), 10);
    assert.equal(reelXp("Medium", "right"), 15);
    assert.equal(reelXp("Hard", "right"), 20);
    assert.equal(reelXp("Hard", "right", true), 25);
    assert.equal(reelXp("Easy", "wrong"), -5);
    assert.equal(reelXp("Medium", "timeout"), -7);
    assert.equal(reelXp("Hard", "wrong", true), -10, "no speed bonus on a wrong answer");
    assert.equal(reelXp("Hard", "skip"), -2);
    assert.equal(reelXp(null, "right"), 15, "an unknown difficulty counts as Medium");
    assert.deepEqual(xpTable("Easy"), { right: 10, fast: 5, wrong: -5, skip: -2 });
  });

  test("guessing an MCQ never pays, even with the speed bonus", () => {
    for (const d of ["Easy", "Medium", "Hard"] as const) {
      const guess = 0.25 * reelXp(d, "right", true) + 0.75 * reelXp(d, "wrong");
      assert.ok(guess <= 0, `${d}: a guess is worth ${guess}`);
    }
  });

  test("the speed bonus needs under 20 s and no time away", () => {
    assert.equal(isFast(19_999, 0), true);
    assert.equal(isFast(20_000, 0), false);
    assert.equal(isFast(5_000, 1), false);
  });
});

describe("question ratings", () => {
  test("labels: Easy 850, Medium 1000, Hard 1150; calibrated questions by their solve rate, on the same line", () => {
    assert.equal(questionRating({ difficulty: "Easy" }), 850);
    assert.equal(questionRating({ difficulty: "Medium" }), 1000);
    assert.equal(questionRating({ difficulty: "Hard" }), 1150);
    assert.equal(questionRating({}), 1000);
    // The calibration's priors land on the labels.
    assert.equal(questionRating({ difficulty: "Hard", calibration: { calibrated: true, solveRate: 0.75 } }), 850);
    assert.equal(questionRating({ difficulty: "Easy", calibration: { calibrated: true, solveRate: 0.35 } }), 1150);
    // Past 0.05 and 0.95 they rate as those.
    assert.equal(questionRating({ calibration: { calibrated: true, solveRate: 1 } }), 700);
    assert.equal(questionRating({ calibration: { calibrated: true, solveRate: 0 } }), 1375);
    // Not calibrated yet: the label decides.
    assert.equal(questionRating({ difficulty: "Hard", calibration: { calibrated: false, solveRate: 0.9 } }), 1150);
  });

  test("a rating window matches calibrated questions by solve rate and the others by label", () => {
    const f = ratingFilter(900, 1100) as { $or: Record<string, unknown>[] };
    assert.deepEqual(f.$or[0], { "calibration.calibrated": true, "calibration.solveRate": { $gte: 0.417, $lte: 0.683 } });
    assert.deepEqual(f.$or[1], { "calibration.calibrated": { $ne: true }, difficulty: { $in: ["Medium", null] } }, "a question without a label counts as Medium");
    const easy = ratingFilter(750, 950) as { $or: Record<string, unknown>[] };
    assert.deepEqual(easy.$or[1], { "calibration.calibrated": { $ne: true }, difficulty: { $in: ["Easy"] } });
    // Below every possible rating: nothing can match.
    assert.equal(ratingFilter(300, 600), null);
    // Only calibrated questions go that high.
    const top = ratingFilter(1300, 1500) as { $or: Record<string, unknown>[] };
    assert.equal(top.$or.length, 1);
    assert.deepEqual(top.$or[0], { "calibration.calibrated": true, "calibration.solveRate": { $gte: 0, $lte: 0.15 } });
  });

  test("each window's rates turn back into ratings inside the window", () => {
    for (const [lo, hi] of [[800, 1000], [1000, 1200], [650, 760]] as const) {
      const f = ratingFilter(lo, hi) as { $or: { "calibration.solveRate"?: { $gte: number; $lte: number } }[] };
      const rates = f.$or[0]["calibration.solveRate"]!;
      for (const rate of [rates.$gte, rates.$lte]) {
        const r = questionRating({ calibration: { calibrated: true, solveRate: rate } });
        assert.ok(r >= lo - 1 && r <= hi + 1, `rate ${rate} rates ${r}, outside ${lo}–${hi}`);
      }
    }
  });
});

describe("the student's level", () => {
  test("a question 150 below them is about a 70% chance", () => {
    assert.ok(Math.abs(expectedScore(1000, 850) - 0.7) < 0.01);
    assert.equal(expectedScore(1000, 1000), 0.5);
  });

  test("right moves the rating up, more when the question was hard; wrong down; a skip half as much and not counted", () => {
    const start = { rating: 1000, answers: 0 };
    const easyRight = rateAnswer(start, 850, "right");
    const hardRight = rateAnswer(start, 1150, "right");
    assert.ok(hardRight.rating > easyRight.rating && easyRight.rating > 1000);
    assert.equal(easyRight.answers, 1);
    const wrong = rateAnswer(start, 850, "wrong");
    const timeout = rateAnswer(start, 850, "timeout");
    const skip = rateAnswer(start, 850, "skip");
    assert.ok(wrong.rating < 1000);
    assert.equal(timeout.rating, wrong.rating, "a time-out counts as wrong");
    assert.ok(skip.rating < 1000 && skip.rating > wrong.rating);
    assert.equal(skip.answers, 0);
  });

  test("it moves twice as fast for the first 20 answers, and stays within 400–1800", () => {
    const fresh = rateAnswer({ rating: 1000, answers: 0 }, 1000, "right").rating - 1000;
    const settled = rateAnswer({ rating: 1000, answers: 20 }, 1000, "right").rating - 1000;
    assert.equal(fresh, 20);
    assert.equal(settled, 10);
    assert.equal(rateAnswer({ rating: 1795, answers: 0 }, 1800, "right").rating, 1800);
    assert.equal(rateAnswer({ rating: 405, answers: 0 }, 400, "wrong").rating, 400);
  });

  test("a subject starts lower when AI Learning finds it weak, higher when strong", () => {
    assert.equal(startRating("weak"), 900);
    assert.equal(startRating("strong"), 1100);
    assert.equal(startRating("even"), 1000);
    assert.equal(startRating(undefined), 1000);
  });

  test("the aim: 150 below for ~70%, a stretch above them, moved by understanding, a step easier after 3 wrong", () => {
    assert.equal(targetRating({ rating: 1000, kind: "weak", wrongRun: 0 }), 850);
    assert.equal(targetRating({ rating: 1000, kind: "stretch", wrongRun: 0 }), 1075);
    assert.equal(targetRating({ rating: 1000, kind: "weak", understanding: "Foundation", wrongRun: 0 }), 750);
    assert.equal(targetRating({ rating: 1000, kind: "weak", understanding: "Advanced", wrongRun: 0 }), 900);
    assert.equal(targetRating({ rating: 1000, kind: "mixed", wrongRun: 2 }), 850);
    assert.equal(targetRating({ rating: 1000, kind: "mixed", wrongRun: 3 }), 700);
    assert.deepEqual(windowsAround(850), [[750, 950], [650, 1050], [500, 1200], null]);
  });
});

describe("the mix", () => {
  test("every 10 reels: 5 weak topics, 2 mistakes due, 2 taught in class, 1 stretch; never two weak ones in a row", () => {
    const kinds = Array.from({ length: 10 }, (_, i) => slotKind(i));
    const count = (k: string) => kinds.filter((x) => x === k).length;
    assert.equal(count("weak"), 5);
    assert.equal(count("due"), 2);
    assert.equal(count("class"), 2);
    assert.equal(count("stretch"), 1);
    for (let i = 1; i < 20; i++) assert.ok(!(slotKind(i) === "weak" && slotKind(i - 1) === "weak"));
    assert.equal(slotKind(15), slotKind(5), "it repeats");
  });

  test("the stretch waits while the student is struggling", () => {
    assert.equal(slotKind(5, 0), "stretch");
    assert.equal(slotKind(5, 3), "mixed");
  });

  test("a mistake comes back 1 day after it was made, then 3, then every 7, counted from its last showing too", () => {
    const now = new Date("2026-12-20T06:30:00Z");
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    assert.equal(dueAfterMs(0), DAY);
    assert.equal(dueAfterMs(1), 3 * DAY);
    assert.equal(dueAfterMs(5), 7 * DAY);
    assert.equal(isDue({ answeredAt: ago(1), returns: 0 }, now), true);
    assert.equal(isDue({ answeredAt: ago(0.5), returns: 0 }, now), false);
    assert.equal(isDue({ answeredAt: ago(2), returns: 1 }, now), false);
    assert.equal(isDue({ answeredAt: ago(10), lastServedAt: ago(0.2), returns: 0 }, now), false, "skipped an hour ago: not again yet");
  });

  test("weaker subjects come up more often, and the subject just shown less", () => {
    assert.equal(subjectWeight(900, false), 4);
    assert.equal(subjectWeight(1000, false), 3);
    assert.equal(subjectWeight(1250, false), 1);
    assert.equal(subjectWeight(1000, true), 1.5);
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const first = { weak: 0, strong: 0 };
    for (let i = 0; i < 2000; i++) {
      const [top] = weightedOrder(["weak", "strong"] as const, (s) => (s === "weak" ? subjectWeight(900, false) : subjectWeight(1250, false)), random);
      first[top]++;
    }
    assert.ok(first.weak > 3 * first.strong * 0.8, `weak first ${first.weak} times, strong ${first.strong}`);
    assert.deepEqual(new Set(weightedOrder([1, 2, 3, 4], () => 1, random)), new Set([1, 2, 3, 4]), "every item once");
  });

  test("the plan: weak and strong topics from AI Learning in the student's subjects, and each subject's lean", () => {
    const plan = planFrom(
      {
        areas: [
          { subject: "Physics", standard: "11", chapter: "Kinematics", topic: "Projectile Motion", title: "Projectile Motion", priority: "Focus first", understanding: { name: "Foundation" } },
          { subject: "Physics", standard: "11", chapter: "Kinematics", topic: "Projectile Motion", title: "Projectile Motion", priority: "Practice next" },
          { subject: "Physics", standard: "11", chapter: "Laws of Motion", topic: "Friction", priority: "Practice next" },
          { subject: "Chemistry", standard: "11", chapter: "Mole Concept", topic: "", priority: "Doing well" },
          { subject: "Biology", standard: "11", chapter: "Cell", topic: "", priority: "Focus first" },
          { subject: "Physics", standard: "11", chapter: "", topic: "x", priority: "Focus first" },
          { subject: "Physics", standard: "11", chapter: "Waves", topic: "", priority: "Not yet studied" },
        ],
      },
      ["Physics", "Chemistry", "Mathematics"]
    );
    assert.deepEqual(plan.weak.map((t) => [t.chapter, t.topic, t.standard, t.focus]), [["Kinematics", "Projectile Motion", "11th", true], ["Laws of Motion", "Friction", "11th", false]]);
    assert.equal(plan.weak[0].understanding, "Foundation");
    assert.equal(plan.weak[1].title, "Friction");
    assert.deepEqual(plan.strong.map((t) => t.chapter), ["Mole Concept"]);
    assert.deepEqual(plan.subjects, [{ subject: "Physics", lean: "weak" }, { subject: "Chemistry", lean: "strong" }, { subject: "Mathematics", lean: "even" }]);
    assert.deepEqual(planFrom(null, ["Physics"]), { weak: [], strong: [], subjects: [{ subject: "Physics", lean: "even" }] });
  });

  test("classes: an 11th student gets 11th, a 12th student both", () => {
    assert.deepEqual(standardsFor("11th"), ["11th"]);
    assert.deepEqual(standardsFor("12th"), ["11th", "12th"]);
    assert.equal(standardsFor(undefined), null);
    assert.equal(standardOf("12"), "12th");
    assert.equal(standardOf("11th"), "11th");
  });
});

describe("the server's clock", () => {
  const start = new Date("2026-12-20T06:30:00Z");
  const at = (ms: number) => new Date(start.getTime() + ms);

  test("a live reel counts its time before and in this run; a paused one stands still", () => {
    assert.deepEqual(clockOf({ status: "live", usedMs: 0, runStartedAt: start }, at(15_000)), { elapsedMs: 15_000, msLeft: 45_000, late: false });
    assert.deepEqual(clockOf({ status: "live", usedMs: 20_000, runStartedAt: start }, at(15_000)), { elapsedMs: 35_000, msLeft: 25_000, late: false });
    assert.deepEqual(clockOf({ status: "paused", usedMs: 20_000, runStartedAt: null }, at(999_000)), { elapsedMs: 20_000, msLeft: 40_000, late: false });
  });

  test("5 s of grace past the minute, then it's late", () => {
    assert.equal(clockOf({ status: "live", usedMs: 0, runStartedAt: start }, at(REELS.limitMs + REELS.graceMs)).late, false);
    assert.equal(clockOf({ status: "live", usedMs: 0, runStartedAt: start }, at(REELS.limitMs + REELS.graceMs + 1)).late, true);
    assert.equal(clockOf({ status: "live", usedMs: 0, runStartedAt: start }, at(70_000)).msLeft, 0);
  });
});

describe("reels rest at night", () => {
  // India time is UTC+5:30, so 11 PM there is 17:30 UTC; the oracle is the date itself.
  const ist = (date: string, time: string) => new Date(`${date}T${time}+05:30`);

  test("no new reels from 11 PM to 5 AM India time", () => {
    assert.deepEqual(REELS.night, { from: 23, to: 5 });
    const times = [
      ["05:00:00", false],
      ["12:00:00", false],
      ["22:59:59", false],
      ["23:00:00", true],
      ["23:59:59", true],
      ["00:00:00", true],
      ["02:30:00", true],
      ["04:59:59", true],
    ] as const;
    for (const [time, night] of times) assert.equal(isNight(ist("2026-12-21", time)), night, time);
  });

  test("they open again at the next 5 AM India time, across a month and a year", () => {
    const opens = (date: string, time: string) => reelsOpenAt(ist(date, time)).toISOString();
    assert.equal(opens("2026-12-21", "23:00:00"), "2026-12-21T23:30:00.000Z");
    assert.equal(opens("2026-12-22", "02:30:00"), "2026-12-21T23:30:00.000Z");
    assert.equal(opens("2026-12-22", "04:59:59"), "2026-12-21T23:30:00.000Z");
    assert.equal(opens("2026-11-30", "23:45:00"), ist("2026-12-01", "05:00:00").toISOString());
    assert.equal(opens("2026-12-31", "23:30:00"), ist("2027-01-01", "05:00:00").toISOString());
  });
});
