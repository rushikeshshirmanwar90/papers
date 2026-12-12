// The one rule that says how well a student knows a topic (Quest AI plan, D1 and D2).
//
// Plain code, never the model: the same answers always give the same label, and a
// teacher or parent can check it by hand. Every screen that rates a topic calls this
// (lib/test-results.ts for one test, lib/topic-stats.ts and ai-learning/intelligence.mjs
// for everything so far), so a topic can't be "weak" on one screen and "average" on
// another for the same evidence. What differs between views is only how much evidence
// is needed before judging (RULES).
//
// Skipped questions count as "not yet shown" (decision 1): the share that decides the
// level is right answers out of the questions put to the student, so a topic skipped
// entirely is Weak (not attempted), not "not enough". Accuracy (right out of answered)
// is still reported for display, as before.

/** Below this share right (%), a topic is weak. */
export const WEAK_BELOW = 40;
/** From this share right (%), a topic is strong. */
export const STRONG_FROM = 70;

export type QuestLevel = "weak" | "getting-there" | "strong" | "not-enough";

/** What the student and teacher read. */
export const LEVEL_LABELS: Record<QuestLevel, string> = {
  weak: "Weak",
  "getting-there": "Getting there",
  strong: "Strong",
  "not-enough": "Not enough yet",
};

/** The AI explanation level each label maps to (explain.ts LEVEL). Strong becomes Advanced only by the companion's own hard-question rule. */
export const AI_LEVEL: Record<QuestLevel, "Foundation" | "Developing" | "Proficient" | null> = {
  weak: "Foundation",
  "getting-there": "Developing",
  strong: "Proficient",
  "not-enough": null,
};

export interface Evidence {
  /** Answers marked right or wrong. */
  answered: number;
  correct: number;
  /** Questions put to the student, answered or not. Unknown (undefined): the same as answered. */
  asked?: number;
  /** Distinct questions among those asked. Unknown: not checked. */
  questions?: number;
  /** Distinct tests, assessments or practice sessions they came from. Unknown: not checked. */
  sessions?: number;
}

export interface Rule {
  /** Questions asked (answered or skipped) before judging. */
  minAnswers: number;
  minQuestions: number;
  minSessions: number;
}

export const RULES = {
  /** One student on one test or self assessment ("This test"). */
  test: { minAnswers: 2, minQuestions: 2, minSessions: 1 },
  /** A class on one test. */
  testClass: { minAnswers: 5, minQuestions: 2, minSessions: 1 },
  /** Everything so far: released tests, self assessments and practice ("Overall"). */
  overall: { minAnswers: 10, minQuestions: 5, minSessions: 2 },
  /** Choosing practice questions (self-assessment Smart mix): not a label anyone sees, so it keeps its looser rule. */
  picking: { minAnswers: 3, minQuestions: 0, minSessions: 0 },
} as const satisfies Record<string, Rule>;

export interface Classified {
  level: QuestLevel;
  /** Right out of answered, in % to one decimal; null when nothing was answered. */
  accuracy: number | null;
  /** Right out of asked (skips count as not yet shown), in % to one decimal; what decides the level. */
  shown: number | null;
  /** Every question of the topic was skipped. */
  notAttempted: boolean;
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

export function classify(evidence: Evidence, rule: Rule): Classified {
  const answered = Math.max(0, evidence.answered || 0);
  const correct = Math.min(answered, Math.max(0, evidence.correct || 0));
  const asked = Math.max(answered, evidence.asked ?? answered);
  const accuracy = pct(correct, answered);
  const shown = pct(correct, asked);
  const notAttempted = asked > 0 && answered === 0;
  const enough =
    asked >= rule.minAnswers &&
    (evidence.questions === undefined || evidence.questions >= rule.minQuestions) &&
    (evidence.sessions === undefined || evidence.sessions >= rule.minSessions);
  if (!enough || shown === null) return { level: "not-enough", accuracy, shown, notAttempted };
  return { level: levelForShare(shown), accuracy, shown, notAttempted };
}

/** The level for a share right, once there is enough evidence. */
export const levelForShare = (share: number): Exclude<QuestLevel, "not-enough"> =>
  share < WEAK_BELOW ? "weak" : share >= STRONG_FROM ? "strong" : "getting-there";

/** The names older API fields use: "average" for the middle (test results, topic stats). */
export const legacyLevel = (level: QuestLevel) => (level === "getting-there" ? "average" : level) as "weak" | "average" | "strong" | "not-enough";

/** The names the AI Learning profile uses (intelligence.mjs classification). */
export const profileClassification = (level: QuestLevel, studied: boolean) =>
  !studied ? "not studied" : level === "not-enough" ? "needs diagnosis" : level === "getting-there" ? "developing" : level;

/** Back from either older name to the shared one. */
export function fromLegacy(level: string | null | undefined): QuestLevel {
  if (level === "weak" || level === "strong") return level;
  if (level === "average" || level === "developing" || level === "getting-there") return "getting-there";
  return "not-enough";
}

/** "Weak in this test · Getting there overall", the line the review screen shows. */
export function bothViews(thisTest: QuestLevel, overall: QuestLevel) {
  const test = `${LEVEL_LABELS[thisTest]} in this test`;
  return overall === "not-enough" ? test : `${test} · ${LEVEL_LABELS[overall]} overall`;
}

/**
 * Which level an explanation is written for: Overall when it is confident, otherwise
 * This test (D2). Null when neither has enough evidence: the explanation starts simply.
 */
export const explanationLevel = (thisTest: QuestLevel, overall: QuestLevel) => AI_LEVEL[overall !== "not-enough" ? overall : thisTest];
