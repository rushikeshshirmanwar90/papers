import type { ReelPlan, ReelPlanTopic } from "@/models/ReelProfile";
import { addDays, istDate, istHour } from "@/lib/engagement/time";
import type { ReelKind, ReelOutcome } from "@/models/ReelServe";

// Question Reels: one question at a time, 60 seconds each, XP up when right and down when
// wrong. The rules here are pure (no database), so they are tested on their own; lib/reels/serve.ts
// runs them against the bank.
//
// The level: each student has an Elo-style rating per subject (1000 = an average student) and
// each question has one too, from how our students really answer it (lib/difficulty) or, until
// it's calibrated, from its label. A question is aimed at about a 70% chance of a right answer:
// rated 150 below the student. After every answer the rating moves by how surprising it was.

export type Band = "Easy" | "Medium" | "Hard";

const DAY = 86_400_000;

export const REELS = {
  /** Time on screen per question. */
  limitMs: 60_000,
  /** For the network: an answer up to 5 s past the limit still counts. */
  graceMs: 5_000,
  /** Right within this, never set aside: the speed bonus. */
  fastMs: 20_000,
  xp: {
    right: { Easy: 10, Medium: 15, Hard: 20 } as Record<Band, number>,
    fast: 5,
    /** Half the gain, so guessing never pays. */
    wrong: { Easy: -5, Medium: -7, Hard: -10 } as Record<Band, number>,
    skip: -2,
  },
  rating: { start: 1000, weak: 900, strong: 1100, min: 400, max: 1800, kNew: 40, kSettled: 20, newAnswers: 20 },
  /** A question without a calibration rates by its label. */
  label: { Easy: 850, Medium: 1000, Hard: 1150 } as Record<Band, number>,
  /** About a 70% chance: a question rated this far below the student. */
  below: 150,
  /** The stretch question: this far above them. */
  stretch: 75,
  /** After this many wrong in a row the next question is a step (one label) easier. */
  easierAfter: 3,
  step: 150,
  /** A topic's understanding in AI Learning moves the aim. */
  understanding: { Foundation: -100, Developing: -50, Proficient: 0, Advanced: 50 } as Record<string, number>,
  /** Rating windows tried in turn around the aim, then any rating. */
  windows: [100, 200, 350],
  /** A question seen in Reels doesn't come back as a new one for 14 days. */
  noRepeatMs: 14 * DAY,
  /** A mistake comes back 1 day later, then 3 days, then every 7 days, until it's answered right. */
  dueDays: [1, 3, 7],
  /** Reels waiting unanswered at most (the app keeps 3 ready, so swiping is instant). */
  queue: 3,
  /** The 10-reel mix: 5 weak topics, 2 mistakes due again, 2 topics taught in class, 1 stretch. */
  slots: ["weak", "class", "weak", "due", "weak", "stretch", "weak", "due", "weak", "class"] as readonly ReelKind[],
  /** The study plan from AI Learning is built again after half an hour. */
  planMs: 30 * 60_000,
  /** A reel is kept for 30 days. */
  keepMs: 30 * DAY,
  /** No new reels from 11 PM to 5 AM India time: sleep locks in the day's learning. */
  night: { from: 23, to: 5 },
};

/** 11 PM to 5 AM India time: Reels rest (a reel already on the phone can still be answered). */
export function isNight(now: Date): boolean {
  const h = istHour(now);
  const { from, to } = REELS.night;
  return from > to ? h >= from || h < to : h >= from && h < to;
}

/** When Reels open again: the next 5 AM India time. */
export function reelsOpenAt(now: Date): Date {
  const at = (date: string) => new Date(`${date}T${String(REELS.night.to).padStart(2, "0")}:00:00+05:30`);
  const today = at(istDate(now));
  return today.getTime() > now.getTime() ? today : at(addDays(istDate(now), 1));
}

/** Why a reel came up, as the card says it. */
export const WHY: Record<ReelKind, string> = {
  weak: "Your weak topic",
  due: "A mistake to fix",
  class: "Taught in class",
  stretch: "Challenge",
  mixed: "Mixed practice",
};

export const bandOf = (difficulty: string | null | undefined): Band => (difficulty === "Easy" || difficulty === "Hard" ? difficulty : "Medium");

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** A settled reel's XP: right +10 · +15 · +20 (+5 within 20 s), wrong or timed out −5 · −7 · −10, skipped −2. */
export function reelXp(difficulty: string | null | undefined, outcome: ReelOutcome, fast = false): number {
  const d = bandOf(difficulty);
  if (outcome === "right") return REELS.xp.right[d] + (fast ? REELS.xp.fast : 0);
  if (outcome === "skip") return REELS.xp.skip;
  return REELS.xp.wrong[d];
}

/** What a reel is worth each way, for its card. */
export function xpTable(difficulty: string | null | undefined) {
  const d = bandOf(difficulty);
  return { right: REELS.xp.right[d], fast: REELS.xp.fast, wrong: REELS.xp.wrong[d], skip: REELS.xp.skip };
}

/**
 * How hard a question is on the students' scale. Calibrated: from its solve rate, on the line
 * through the calibration's label priors (0.75 Easy → 850, 0.55 Medium → 1000, 0.35 Hard → 1150),
 * so a question with few answers rates like its label. Otherwise by the label.
 */
export function questionRating(q: { difficulty?: string | null; calibration?: { calibrated?: boolean; solveRate?: number | null } | null }): number {
  const rate = q.calibration?.calibrated ? q.calibration.solveRate : null;
  if (typeof rate === "number" && Number.isFinite(rate)) return Math.round(1000 - 750 * (clamp(rate, 0.05, 0.95) - 0.55));
  return REELS.label[bandOf(q.difficulty)];
}

/** The Mongo filter for questions rated lo–hi (calibrated ones by solve rate, the rest by label); null when none can be. */
export function ratingFilter(lo: number, hi: number): Record<string, unknown> | null {
  // rating = 1000 − 750·(rate − 0.55), so the rate for a rating is 0.55 − (rating − 1000)/750.
  const rateAt = (rating: number) => Math.round((0.55 - (rating - 1000) / 750) * 1000) / 1000;
  const from = rateAt(hi);
  const to = rateAt(lo);
  const parts: Record<string, unknown>[] = [];
  // Rates past 0.05 and 0.95 rate as those (1375 and 700).
  if (from <= 0.95 && to >= 0.05) parts.push({ "calibration.calibrated": true, "calibration.solveRate": { $gte: from <= 0.05 ? 0 : from, $lte: to >= 0.95 ? 1 : to } });
  const labels = (Object.keys(REELS.label) as Band[]).filter((b) => REELS.label[b] >= lo && REELS.label[b] <= hi);
  // A question without a label counts as Medium.
  if (labels.length) parts.push({ "calibration.calibrated": { $ne: true }, difficulty: { $in: labels.includes("Medium") ? [...labels, null] : labels } });
  return parts.length ? { $or: parts } : null;
}

/** The chance a student rated `student` answers a question rated `question` right. */
export const expectedScore = (student: number, question: number) => 1 / (1 + 10 ** ((question - student) / 400));

/**
 * A subject's rating after an answer. Right moves it up, more when the question was hard for
 * them; wrong and timed out move it down; a skip moves it down half as much and isn't counted as
 * an answer. It moves twice as fast for the first 20 answers.
 */
export function rateAnswer(r: { rating: number; answers: number }, questionRating: number, outcome: ReelOutcome): { rating: number; answers: number } {
  const k = r.answers < REELS.rating.newAnswers ? REELS.rating.kNew : REELS.rating.kSettled;
  const score = outcome === "right" ? 1 : 0;
  const weight = outcome === "skip" ? 0.5 : 1;
  const next = r.rating + weight * k * (score - expectedScore(r.rating, questionRating));
  return { rating: Math.round(clamp(next, REELS.rating.min, REELS.rating.max)), answers: r.answers + (outcome === "skip" ? 0 : 1) };
}

/** Where a subject's rating starts: lower when AI Learning finds it weak, higher when strong. */
export const startRating = (lean?: string | null) => (lean === "weak" ? REELS.rating.weak : lean === "strong" ? REELS.rating.strong : REELS.rating.start);

/**
 * The rating to aim the next question at: about a 70% chance (a stretch: above them), moved by
 * the topic's understanding, and a step easier after 3 wrong in a row.
 */
export function targetRating({ rating, kind, understanding, wrongRun }: { rating: number; kind: ReelKind; understanding?: string | null; wrongRun: number }): number {
  let target = kind === "stretch" ? rating + REELS.stretch : rating - REELS.below;
  target += REELS.understanding[understanding ?? ""] ?? 0;
  if (wrongRun >= REELS.easierAfter) target -= REELS.step;
  return Math.round(target);
}

/** The rating windows to try around an aim, nearest first; null is "any rating". */
export const windowsAround = (target: number): ([number, number] | null)[] => [...REELS.windows.map((w): [number, number] => [target - w, target + w]), null];

/** The kind of the reel at a place in the mix. A stretch waits while the student is struggling. */
export function slotKind(slot: number, wrongRun = 0): ReelKind {
  const kind = REELS.slots[((slot % REELS.slots.length) + REELS.slots.length) % REELS.slots.length];
  return kind === "stretch" && wrongRun >= REELS.easierAfter ? "mixed" : kind;
}

/** The kinds to try in turn when a kind has nothing to show. */
export const FALLBACK: Record<ReelKind, ReelKind[]> = {
  weak: ["weak", "mixed"],
  due: ["due", "weak", "mixed"],
  class: ["class", "weak", "mixed"],
  stretch: ["stretch", "mixed"],
  mixed: ["mixed"],
};

/** How long after a mistake (or its last showing) it comes back. `returns`: times it came back and was missed again. */
export const dueAfterMs = (returns: number) => REELS.dueDays[clamp(returns, 0, REELS.dueDays.length - 1)] * DAY;

/** A mistake (latest answer wrong) is due when its wait since the answer and since it was last shown is over. */
export function isDue(m: { answeredAt: Date; lastServedAt?: Date | null; returns: number }, now: Date): boolean {
  const last = Math.max(m.answeredAt.getTime(), m.lastServedAt?.getTime() ?? 0);
  return now.getTime() - last >= dueAfterMs(m.returns);
}

/** Weaker subjects come up more often: weight 4 at 900 and below, 1 at 1200 and above; half for the subject just shown. */
export function subjectWeight(rating: number, justShown: boolean): number {
  const weight = clamp((1300 - rating) / 100, 1, 4);
  return justShown ? weight / 2 : weight;
}

/** The items in a weighted random order (each drawn without putting it back). */
export function weightedOrder<T>(items: readonly T[], weight: (item: T) => number, random: () => number): T[] {
  const left = items.map((item) => ({ item, w: Math.max(0, weight(item)) }));
  const out: T[] = [];
  while (left.length) {
    const total = left.reduce((sum, x) => sum + x.w, 0);
    let i = 0;
    if (total > 0) {
      let r = random() * total;
      for (i = 0; i < left.length - 1; i++) {
        r -= left[i].w;
        if (r < 0) break;
      }
    }
    out.push(left[i].item);
    left.splice(i, 1);
  }
  return out;
}

/**
 * A reel's clock: the time used (before this run and in it), what's left, and whether it is past
 * the limit and the grace (an answer then counts as timed out; a reel left like that is lost).
 */
export function clockOf(r: { status: string; usedMs: number; runStartedAt: Date | null }, now: Date) {
  const run = r.status === "live" && r.runStartedAt ? Math.max(0, now.getTime() - r.runStartedAt.getTime()) : 0;
  const elapsedMs = Math.max(0, r.usedMs) + run;
  return { elapsedMs, msLeft: Math.max(0, REELS.limitMs - elapsedMs), late: elapsedMs > REELS.limitMs + REELS.graceMs };
}

/** The speed bonus: right within 20 s, and never set aside (no thinking time off screen). */
export const isFast = (elapsedMs: number, leaves: number) => elapsedMs < REELS.fastMs && leaves === 0;

/** "11" and "11th" are "11th". */
export function standardOf(value: unknown): string {
  const s = String(value ?? "").trim();
  const m = /^(9|10|11|12)(th)?$/i.exec(s);
  return m ? `${m[1]}th` : s;
}

/** The classes a student's reels come from: 11th for an 11th student, both for a 12th; null: any. */
export const standardsFor = (standard?: string | null): string[] | null => (standard === "11th" ? ["11th"] : standard === "12th" ? ["11th", "12th"] : null);

export const topicKey = (t: { subject: string; chapter: string; topic?: string | null }) => `${t.subject}|${t.chapter}|${t.topic ?? ""}`.toLowerCase();

/** A study-plan area (lib/ai-learning/companion.mjs buildCompanion → areas). */
export interface CompanionArea {
  subject: string;
  standard?: string | number | null;
  chapter?: string | null;
  topic?: string | null;
  title?: string | null;
  priority?: string | null;
  understanding?: { name?: string | null } | null;
}

const WEAK = new Set(["Focus first", "Practice next"]);
const STRONG = new Set(["Doing well", "Revise soon"]);

/** The plan Reels picks from: the student's weak and strong topics in their subjects, and which way each subject leans. */
export function planFrom(companion: { areas?: CompanionArea[] } | null | undefined, subjects: readonly string[]): ReelPlan {
  const usable = (companion?.areas ?? []).filter((a) => subjects.includes(a.subject) && !!a.chapter?.trim());
  const topicOf = (a: CompanionArea): ReelPlanTopic => ({
    subject: a.subject,
    standard: standardOf(a.standard),
    chapter: a.chapter!.trim(),
    topic: a.topic?.trim() ?? "",
    title: a.title?.trim() || a.topic?.trim() || a.chapter!.trim(),
    understanding: a.understanding?.name ?? null,
    focus: a.priority === "Focus first",
  });
  const unique = (list: ReelPlanTopic[]) => {
    const seen = new Set<string>();
    return list.filter((t) => {
      const key = `${topicKey(t)}|${t.standard}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  const weak = unique(usable.filter((a) => WEAK.has(a.priority ?? "")).map(topicOf)).slice(0, 30);
  const strong = unique(usable.filter((a) => STRONG.has(a.priority ?? "")).map(topicOf)).slice(0, 20);
  return {
    weak,
    strong,
    subjects: subjects.map((subject) => {
      const w = weak.filter((t) => t.subject === subject).length;
      const s = strong.filter((t) => t.subject === subject).length;
      return { subject, lean: w > s ? "weak" : s > w ? "strong" : "even" };
    }),
  };
}
