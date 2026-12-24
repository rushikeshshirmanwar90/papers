// Balancing check for XP v2 (XP_LEVELS_LEADERBOARD_PLAN.md §5.3 and §11): four student personas
// play 730 days through the real rules (firstTryXp, the level curve, the practice cap). Fails when a
// change to the numbers breaks the pacing or the fairness the plan promises. Pure, no database.
// Run with: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { ENGAGEMENT_V2 } from "@/lib/engagement/config";
import { levelsFor } from "@/lib/engagement/levels";
import { firstTryXp } from "@/lib/engagement/rules";

type Persona = { perDay: number; mix: [number, number, number]; accuracy: [number, number, number]; daysPerWeek: number };
const PERSONAS: Record<string, Persona> = {
  ambitious: { perDay: 40, mix: [0.2, 0.4, 0.4], accuracy: [0.85, 0.7, 0.5], daysPerWeek: 7 },
  anxious: { perDay: 15, mix: [0.5, 0.4, 0.1], accuracy: [0.7, 0.55, 0.35], daysPerWeek: 5 },
  inconsistent: { perDay: 10, mix: [0.6, 0.3, 0.1], accuracy: [0.65, 0.45, 0.3], daysPerWeek: 3 },
  median: { perDay: 20, mix: [0.4, 0.4, 0.2], accuracy: [0.75, 0.6, 0.4], daysPerWeek: 5 },
};
const D = ["Easy", "Medium", "Hard"] as const;
const L = levelsFor(2);

/** Expected XP per day and per week, the day each level is reached, over two years (one test a week). */
function play(p: Persona) {
  let xp = 0;
  const weeks: number[] = [];
  const reached = new Map<number, number>();
  for (let day = 1; day <= 730; day++) {
    if (day % 7 < p.daysPerWeek) {
      const context = { version: 2 as const, level: L.levelForXp(xp), msSinceLastAnswer: null };
      let practice = 0;
      D.forEach((d, i) => {
        const n = p.perDay * p.mix[i];
        practice += n * (p.accuracy[i] * firstTryXp(d, true, context).xp + (1 - p.accuracy[i]) * firstTryXp(d, false, context).xp);
      });
      xp += Math.min(practice, ENGAGEMENT_V2.practicePerDay);
    }
    if (day % 7 === 0) {
      xp += ENGAGEMENT_V2.testSubmitted;
      weeks.push(xp - weeks.reduce((a, b) => a + b, 0));
    }
    const level = L.levelForXp(xp);
    for (let l = 2; l <= level; l++) if (!reached.has(l)) reached.set(l, day);
  }
  return { weeks, reached, finalLevel: L.levelForXp(xp) };
}

test("the most active student earns at most 3× the median each week (weeks 1, 14 and 52)", () => {
  const top = play(PERSONAS.ambitious), median = play(PERSONAS.median);
  for (const w of [0, 13, 51]) assert.ok(top.weeks[w] <= 3 * median.weeks[w], `week ${w + 1}: ${top.weeks[w]} vs median ${median.weeks[w]}`);
});

test("fast start: the median student reaches L5 within 3 days and L10 within 7–14 days", () => {
  const { reached } = play(PERSONAS.median);
  assert.ok(reached.get(5)! <= 3, `L5 on day ${reached.get(5)}`);
  assert.ok(reached.get(10)! >= 7 && reached.get(10)! <= 14, `L10 on day ${reached.get(10)}`);
});

test("long road: nobody runs out of levels, and everyone keeps rising for two years", () => {
  for (const [name, p] of Object.entries(PERSONAS)) {
    const { finalLevel, reached } = play(p);
    assert.ok(finalLevel >= 30 && finalLevel <= 100, `${name} ends at L${finalLevel}`);
    assert.ok(reached.get(10)! <= 35, `${name} reaches L10 within five weeks (day ${reached.get(10)})`);
  }
});
