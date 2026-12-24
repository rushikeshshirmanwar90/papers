// Every tunable number of the engagement system (XP, goals, streaks), in one
// place. Logic lives in the other files of this folder; the app only shows
// what the server computes.

export const ENGAGEMENT = {
  xp: {
    /** First try at a practice question, right: this × the difficulty multiplier. */
    practiceCorrect: 10,
    /** First try, wrong: effort credit. */
    practiceWrong: 2,
    difficulty: { Easy: 1, Medium: 1.5, Hard: 2 } as Record<string, number>,
    /** A question whose last answer was wrong, now right: once per question per IST day. */
    mistakeFixed: 15,
    /** Self-assessment: per attempted question (skipped ones earn nothing), at most selfMax. */
    selfPerQuestion: 3,
    selfMax: 120,
    /** An assigned test finished: participation only, never based on marks. */
    testSubmitted: 80,
  },
  caps: {
    /** Practice-answer XP stops here each IST day; other sources still count. */
    practicePerDay: 400,
  },
  speedGuard: {
    /** An answer this soon after the previous one is "fast"… */
    minGapMs: 4000,
    /** …and fast answers beyond this many in a row earn 0 XP (still marked and saved). */
    streakOfFast: 3,
  },
  /** IST hours [from, to): XP still counts, but not toward the weekly league. */
  lateNight: { fromHour: 0, toHour: 5 },
  goals: { chill: 50, regular: 100, serious: 200, beast: 300 },
  defaultGoal: "regular" as const,
  streak: {
    /** One freeze earned for every this many consecutive streak days… */
    freezeEvery: 7,
    /** …holding at most this many. */
    maxFreezes: 2,
  },
} as const;

/**
 * Rules v2 (XP_LEVELS_LEADERBOARD_PLAN.md §4–§5), switched on per tuition with
 * `Tuition.engagement.rulesVersion: 2` (scripts/engagement-rules-v2.mjs). Tuitions
 * without it keep the v1 numbers above. The league, streak and goals are the same
 * in both.
 */
export const ENGAGEMENT_V2 = {
  /** First try ever at a practice question. */
  practice: {
    correct: { Easy: 10, Medium: 16, Hard: 24 } as Record<string, number>,
    wrong: { Easy: 2, Medium: 3, Hard: 4 } as Record<string, number>,
  },
  /**
   * Challenge scaling: the share of the correct-answer XP paid at each level, so
   * levels 1–10 come fast and later levels need harder questions. Hard always pays full.
   * Bands are [from level, Easy, Medium, Hard], the last band whose `from` is reached applies.
   */
  levelFactor: [
    [1, 1, 1, 1],
    [11, 0.8, 1, 1],
    [21, 0.6, 0.9, 1],
    [31, 0.4, 0.75, 1],
  ] as const,
  /** A previously wrong question now right, once per question per IST day. Never level-scaled. */
  mistakeFixed: { Easy: 10, Medium: 15, Hard: 20 } as Record<string, number>,
  /** Self-assessment: per attempted question by difficulty, at most selfMax. */
  selfPerQuestion: { Easy: 2, Medium: 3, Hard: 4 } as Record<string, number>,
  selfMax: 120,
  testSubmitted: 80,
  /** Practice-answer XP per IST day (v1: 400). Keeps the most active student within 3× the median, also after a year (tests/xp-balance.test.ts). */
  practicePerDay: 300,
  /** A Medium or Hard answer this soon after the previous answer earns at most the Easy amount: a guess, not a solve. */
  guessGapMs: 5000,
  /** Learn & check: after opening a topic's explanation, this many check answers that day earn the bonus once (§6). */
  learnCheckQuestions: 3,
  learnCheckBonus: 15,
} as const;

export type RulesVersion = 1 | 2;
/** A tuition's rules version: 2 only when set; everything else is 1. */
export const rulesVersionOf = (engagement: { rulesVersion?: number } | null | undefined): RulesVersion => (engagement?.rulesVersion === 2 ? 2 : 1);

/** A known difficulty name; anything else counts as Easy (as in v1). */
export const difficultyName = (difficulty: string | null | undefined) => (difficulty === "Medium" || difficulty === "Hard" ? difficulty : "Easy");

/** The share of correct-answer XP paid at `level` for a question of `difficulty` (v2). */
export function levelFactorOf(level: number, difficulty: string | null | undefined) {
  const column = { Easy: 1, Medium: 2, Hard: 3 }[difficultyName(difficulty)];
  let factor = 1;
  for (const band of ENGAGEMENT_V2.levelFactor) if (level >= band[0]) factor = band[column];
  return factor;
}

/** The practice cap that applies under a rules version. */
export const practiceCapOf = (version: RulesVersion) => (version === 2 ? ENGAGEMENT_V2.practicePerDay : ENGAGEMENT.caps.practicePerDay);

export type GoalKey = keyof typeof ENGAGEMENT.goals;

export const goalXpOf = (goal: string | null | undefined) =>
  ENGAGEMENT.goals[(goal ?? ENGAGEMENT.defaultGoal) as GoalKey] ?? ENGAGEMENT.goals[ENGAGEMENT.defaultGoal];

/** The difficulty multiplier; an unknown difficulty counts as Easy. */
export const difficultyOf = (difficulty: string | null | undefined) => ENGAGEMENT.xp.difficulty[difficulty ?? ""] ?? 1;
