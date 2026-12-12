// Quest AI Phase 0: the one classifier every screen uses (src/lib/quest-ai/classify.ts).
// Run with: npm test
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { AI_LEVEL, LEVEL_LABELS, RULES, bothViews, classify, explanationLevel, fromLegacy, legacyLevel, levelForShare, profileClassification } from "@/lib/quest-ai/classify";
import { levelFromPercent } from "@/lib/assessment-pick";
// @ts-expect-error -- plain JavaScript module
import { summarize } from "@/lib/ai-learning/intelligence.mjs";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:1/unused"; // module-load check only; nothing connects
let levelOf: typeof import("@/lib/topic-stats").levelOf;
before(async () => ({ levelOf } = await import("@/lib/topic-stats")));

test("thresholds: weak below 40 %, strong from 70 %, the middle is Getting there", () => {
  assert.equal(levelForShare(39.9), "weak");
  assert.equal(levelForShare(40), "getting-there");
  assert.equal(levelForShare(69.9), "getting-there");
  assert.equal(levelForShare(70), "strong");
  assert.deepEqual(Object.values(LEVEL_LABELS), ["Weak", "Getting there", "Strong", "Not enough yet"]);
});

test("This test: two questions asked are enough; one is not", () => {
  assert.equal(classify({ answered: 1, correct: 0, questions: 1 }, RULES.test).level, "not-enough");
  assert.equal(classify({ answered: 2, correct: 0, questions: 2 }, RULES.test).level, "weak");
  assert.equal(classify({ answered: 4, correct: 2, questions: 4 }, RULES.test).level, "getting-there");
  assert.equal(classify({ answered: 4, correct: 3, questions: 4 }, RULES.test).level, "strong");
});

test("skipped questions count as not yet shown; a topic skipped entirely is weak, not attempted", () => {
  // 1 right, 3 skipped: 100 % accuracy on what was answered, but 25 % shown, so weak.
  const partly = classify({ answered: 1, correct: 1, asked: 4, questions: 4 }, RULES.test);
  assert.deepEqual([partly.level, partly.accuracy, partly.shown, partly.notAttempted], ["weak", 100, 25, false]);
  const skipped = classify({ answered: 0, correct: 0, asked: 3, questions: 3 }, RULES.test);
  assert.deepEqual([skipped.level, skipped.accuracy, skipped.shown, skipped.notAttempted], ["weak", null, 0, true]);
  // Nothing asked at all is just no evidence.
  assert.equal(classify({ answered: 0, correct: 0 }, RULES.test).level, "not-enough");
});

test("Overall needs 10 questions asked, 5 distinct questions and 2 sessions", () => {
  const base = { answered: 10, correct: 2, questions: 5, sessions: 2 };
  assert.equal(classify(base, RULES.overall).level, "weak");
  assert.equal(classify({ ...base, answered: 9 }, RULES.overall).level, "not-enough");
  assert.equal(classify({ ...base, questions: 4 }, RULES.overall).level, "not-enough");
  assert.equal(classify({ ...base, sessions: 1 }, RULES.overall).level, "not-enough");
  // Counts a caller doesn't track are not checked.
  assert.equal(classify({ answered: 10, correct: 8 }, RULES.overall).level, "strong");
});

test("every place agrees: test results, topic stats, the self-assessment report and the AI Learning profile", () => {
  for (const [answered, correct] of [[10, 2], [10, 5], [10, 8]] as const) {
    const shared = classify({ answered, correct, questions: 10, sessions: 2 }, RULES.overall).level;
    assert.equal(levelOf({ answered, correct, questions: 10, sessions: 2 }), legacyLevel(shared));
    assert.equal(levelFromPercent((correct / answered) * 100), legacyLevel(shared));
    const rows = Array.from({ length: answered }, (_, i) => ({ sourceId: `q${i}`, assessmentId: `a${i % 2}`, selected: "A", correct: i < correct, at: new Date().toISOString() }));
    assert.equal(summarize(rows, Date.now()).classification, profileClassification(shared, true));
  }
});

test("the AI level and the review line follow Overall when it is known, else This test", () => {
  assert.equal(explanationLevel("weak", "getting-there"), "Developing");
  assert.equal(explanationLevel("weak", "not-enough"), "Foundation");
  assert.equal(explanationLevel("not-enough", "not-enough"), null);
  assert.equal(AI_LEVEL.strong, "Proficient");
  assert.equal(bothViews("weak", "getting-there"), "Weak in this test · Getting there overall");
  assert.equal(bothViews("weak", "not-enough"), "Weak in this test");
  assert.equal(fromLegacy("average"), "getting-there");
  assert.equal(fromLegacy("developing"), "getting-there");
  assert.equal(fromLegacy("needs diagnosis"), "not-enough");
});
