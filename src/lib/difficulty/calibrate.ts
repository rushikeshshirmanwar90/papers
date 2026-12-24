// A question's "effective difficulty" from how students actually answer it on the first try
// (XP_LEVELS_LEADERBOARD_PLAN.md §3). Pure: the evidence is collected in evidence.ts and the
// results are written by run.ts.
//
// 1. MCQ answers are corrected for guessing (4 options): solved = (right − ¼·n) / ¾.
// 2. The rate is smoothed toward the bank's label: p̂ = (solved + k·p₀) / (n + k), so with few
//    answers the label decides and with many our students decide.
// 3. Bands: p̂ ≥ 0.65 Easy · 0.40–0.65 Medium · < 0.40 Hard, with hysteresis: moving into a band
//    needs 0.05 past its line, staying needs only 0.05 short of it, so a question doesn't flip.
// 4. Below minAnswers the label stays.

export const CALIBRATION = {
  /** Version of these rules, stored with each result. */
  version: 1,
  minAnswers: 30,
  /** Pseudo-answers the label is worth. */
  k: 20,
  /** The label's expected solve rate (after guess correction). An unknown label counts as Medium. */
  prior: { Easy: 0.75, Medium: 0.55, Hard: 0.35 } as Record<Band, number>,
  easyFrom: 0.65,
  hardBelow: 0.4,
  hysteresis: 0.05,
  /** Chance of guessing an MCQ right. */
  guess: 0.25,
} as const;

export type Band = "Easy" | "Medium" | "Hard";
const bandName = (label: string | null | undefined): Band => (label === "Easy" || label === "Hard" ? label : "Medium");

/** Answer types that say something about difficulty. Bonus and Descriptive questions are left out. */
export const calibratable = (answerType: string | null | undefined) => answerType === "MCQ" || answerType === "Numerical" || !answerType;

/** The share solved by knowing, not guessing: MCQ rates are corrected; Numerical can't be guessed. */
export function solvedShare(right: number, answers: number, answerType: string | null | undefined) {
  if (answers <= 0) return 0;
  const rate = right / answers;
  if (answerType === "Numerical") return rate;
  return Math.min(1, Math.max(0, (rate - CALIBRATION.guess) / (1 - CALIBRATION.guess)));
}

/** The band of a smoothed rate, given the band the question has now (hysteresis). */
export function bandOf(rate: number, current: Band): Band {
  const { easyFrom, hardBelow, hysteresis: h } = CALIBRATION;
  const line = (x: number) => Math.round(x * 1000) / 1000; // 0.65 + 0.05 is 0.7000000000000001 otherwise
  const easyLine = line(current === "Easy" ? easyFrom - h : easyFrom + h);
  const hardLine = line(current === "Hard" ? hardBelow + h : hardBelow - h);
  if (rate >= easyLine) return "Easy";
  if (rate < hardLine) return "Hard";
  return "Medium";
}

export interface CalibrationInput {
  right: number;
  answers: number;
  answerType?: string | null;
  /** The bank's label. */
  label?: string | null;
  /** The band an earlier calibration gave it, if any (the hysteresis starts from it). */
  previous?: string | null;
}

export interface Calibration {
  difficulty: Band;
  /** Smoothed, guess-corrected solve rate (0–1, 3 decimals). */
  solveRate: number;
  /** Raw share answered right on the first try (0–1, 3 decimals). */
  rawRate: number;
  answers: number;
  /** false when there aren't enough answers yet: `difficulty` is then the label. */
  calibrated: boolean;
  version: number;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

export function calibrate({ right, answers, answerType, label, previous }: CalibrationInput): Calibration {
  const labelBand = bandName(label);
  const solved = solvedShare(right, answers, answerType) * answers;
  const p = (solved + CALIBRATION.k * CALIBRATION.prior[labelBand]) / (answers + CALIBRATION.k);
  const enough = answers >= CALIBRATION.minAnswers;
  return {
    difficulty: enough ? bandOf(p, previous ? bandName(previous) : labelBand) : labelBand,
    solveRate: round3(p),
    rawRate: answers ? round3(right / answers) : 0,
    answers,
    calibrated: enough,
    version: CALIBRATION.version,
  };
}

/** The difficulty XP and practice should use: the calibrated one when there is one, else the label. */
export function effectiveDifficulty(q: { difficulty?: string | null; calibration?: { difficulty?: string; calibrated?: boolean } | null }) {
  return q.calibration?.calibrated && q.calibration.difficulty ? q.calibration.difficulty : q.difficulty ?? null;
}
