import type { Session } from "@/lib/auth";
import { ENGAGEMENT, earnTable, goalXpOf, practiceCapOf, rulesVersionOf, type RulesVersion } from "@/lib/engagement/config";
import { addLeagueXp, boardsOf } from "@/lib/engagement/league";
import { levelsFor, nextTitleOf } from "@/lib/engagement/levels";
import { emptyStreak, markStreakDay, rollStreak, type StreakState } from "@/lib/engagement/streak";
import { istDate, istHour, istWeekKey } from "@/lib/engagement/time";
import DailyActivity, { type DailyActivityDoc } from "@/models/DailyActivity";
import StudentEngagement, { type StudentEngagementDoc } from "@/models/StudentEngagement";
import Tuition from "@/models/Tuition";
import XpEvent from "@/models/XpEvent";

// The award engine: the ONLY place XP is granted. Routes describe a learning
// action (kind, a deterministic key, base XP); the engine applies the per-tuition
// flag, the speed guard, the daily practice cap and the late-night guard, writes
// the ledger once per key, then updates the day, the level and the streak.
// Routes call it through safeAward (or the hooks in rules.ts), which never throw.

type Id = { toString(): string } | string;

export interface AwardStudent {
  _id: Id;
  tuitionId: Id;
  batchId?: Id | null;
}

/** What the engine knows when it works out an award's XP (rules v2 need the level and the answer gap). */
export interface XpContext {
  version: RulesVersion;
  /** The student's level before this award, under `version`. */
  level: number;
  /** Time since the student's previous practice answer; null when there was none. */
  msSinceLastAnswer: number | null;
}

/** XP before guards and caps, and how it was made (stored in the ledger as `breakdown`). */
export interface XpDecision {
  xp: number;
  breakdown?: Record<string, unknown>;
}

export interface AwardInput {
  student: AwardStudent;
  kind: string;
  /** Deterministic, e.g. practice:<sid>:<qid>:first. The same key awards once. */
  key: string;
  /** Base XP before guards and caps, or a rule that works it out from the rules version and the level. */
  xp: number | ((context: XpContext) => XpDecision);
  meta?: Record<string, unknown>;
  at?: Date;
  /** A practice answer: counts toward the daily cap and the speed guard. */
  practice?: boolean;
  /** Counts this IST date as a streak day if it is today (exam-day protection). */
  streakDate?: string;
  /** Practice counters for the day. */
  counts?: { question?: boolean; correct?: boolean; fixed?: boolean };
  /**
   * Reels: the XP may be negative, a loss. A loss never takes the total below 0, comes off the
   * day, the week's league and the level too, and never undoes a goal already met. With
   * `practice`, once the day's practice XP is full the award changes nothing either way.
   */
  signed?: boolean;
}

/** What the app shows in the progress header (GET /api/engagement/me and every `engagement` field). */
export interface MeSnapshot {
  enabled: true;
  xp: ReturnType<ReturnType<typeof levelsFor>["levelProgress"]> & { total: number };
  today: { date: string; xp: number; goal: number; goalKey: string; goalMet: boolean; practiceXp: number; practiceCap: number };
  streak: { current: number; longest: number; freezes: number; maxFreezes: number; securedToday: boolean };
  /** What each action pays at the student's level, and the next title (the app's "How you earn XP"). */
  earn: ReturnType<typeof earnTable> & { nextTitle: { title: string; level: number } | null };
}

/** An award that crossed into a higher level: for one celebration and the title. */
export interface LevelUp {
  from: number;
  to: number;
  title: string;
}

/** A loss that took the student back below where their level starts. */
export interface LevelDown {
  from: number;
  to: number;
  title: string;
}

export type EngagementField =
  | { enabled: true; xpAwarded: number; duplicate: boolean; me: MeSnapshot; levelUp?: LevelUp | null; levelDown?: LevelDown | null; breakdown?: Record<string, unknown> }
  | { enabled: false };

/** The award target for a logged-in student (requireUser guarantees the tuition). */
export const studentOf = (session: Session): AwardStudent => ({ _id: session.user._id, tuitionId: session.tuitionId, batchId: session.user.batchId ?? null });

const str = (id: Id | null | undefined) => (id == null ? null : String(id));

/** Whether the tuition has engagement on, and which XP rules it uses. */
export async function engagementSettings(tuitionId: Id): Promise<{ enabled: boolean; version: RulesVersion }> {
  const t = await Tuition.findById(str(tuitionId)).select("engagement").lean<{ engagement?: { enabled?: boolean; rulesVersion?: number } }>();
  return { enabled: t?.engagement?.enabled !== false, version: rulesVersionOf(t?.engagement) };
}

export async function engagementEnabled(tuitionId: Id) {
  return (await engagementSettings(tuitionId)).enabled;
}

const isDuplicateKey = (e: unknown) => (e as { code?: number })?.code === 11000;

/** The student's profile, created if missing and its streak rolled to `today`. */
export async function ensureEngagement(student: AwardStudent, today: string): Promise<StudentEngagementDoc> {
  const studentId = str(student._id);
  let eng: StudentEngagementDoc | null = null;
  try {
    eng = (await StudentEngagement.findOneAndUpdate(
      { studentId },
      { $setOnInsert: { studentId, tuitionId: str(student.tuitionId), batchId: str(student.batchId), streak: emptyStreak() } },
      { upsert: true, returnDocument: "after" }
    )) as StudentEngagementDoc;
  } catch (e) {
    if (!isDuplicateKey(e)) throw e; // two first requests at once: the other one created it
    eng = (await StudentEngagement.findOne({ studentId })) as StudentEngagementDoc;
  }
  return rollTo(eng, today);
}

const streakOf = (eng: StudentEngagementDoc): StreakState => ({
  current: eng.streak?.current ?? 0,
  longest: eng.streak?.longest ?? 0,
  lastGoalDate: eng.streak?.lastGoalDate ?? null,
  freezes: eng.streak?.freezes ?? 0,
});

/**
 * Writes a streak change only if nobody changed the streak since we read it,
 * so two requests at once can't double-count a day or double-spend a freeze.
 * On a conflict it re-reads and tries again.
 */
async function updateStreak(eng: StudentEngagementDoc, change: (s: StreakState) => StreakState): Promise<StudentEngagementDoc> {
  let doc = eng;
  for (let tries = 0; tries < 3; tries++) {
    const before = streakOf(doc);
    const after = change(before);
    if (after === before) return doc;
    const updated = (await StudentEngagement.findOneAndUpdate(
      { _id: doc._id, "streak.lastGoalDate": before.lastGoalDate, "streak.current": before.current, "streak.freezes": before.freezes },
      { $set: { streak: after } },
      { returnDocument: "after" }
    )) as StudentEngagementDoc | null;
    if (updated) return updated;
    doc = (await StudentEngagement.findById(doc._id)) as StudentEngagementDoc;
  }
  return doc;
}

const rollTo = (eng: StudentEngagementDoc, today: string) => updateStreak(eng, (s) => rollStreak(s, today).state);

/** Speed guard: a fast answer (< minGapMs after the previous) beyond streakOfFast in a row earns 0. */
async function speedGuard(eng: StudentEngagementDoc, at: Date, xp: number): Promise<number> {
  const { minGapMs, streakOfFast } = ENGAGEMENT.speedGuard;
  const last = eng.lastAnswerAt;
  const fast = !!last && at.getTime() - last.getTime() < minGapMs && at.getTime() >= last.getTime();
  const fastRun = fast ? (eng.fastRun ?? 0) + 1 : 0;
  await StudentEngagement.updateOne({ _id: eng._id }, { $set: { lastAnswerAt: at, fastRun } });
  return fastRun > streakOfFast ? 0 : xp;
}

/** The snapshot the app shows, from the profile and today's row. */
export function snapshotOf(eng: StudentEngagementDoc, day: Pick<DailyActivityDoc, "xp" | "goalXp" | "goalMet" | "practiceXp"> | null, today: string, version: RulesVersion = 1): MeSnapshot {
  const total = Math.max(0, eng.totalXp ?? 0);
  const s = streakOf(eng);
  return {
    enabled: true,
    xp: { total, ...levelsFor(version).levelProgress(total) },
    today: {
      date: today,
      xp: Math.max(0, day?.xp ?? 0),
      goal: day?.goalXp ?? goalXpOf(eng.goal),
      goalKey: eng.goal ?? ENGAGEMENT.defaultGoal,
      goalMet: day?.goalMet ?? false,
      practiceXp: Math.max(0, day?.practiceXp ?? 0),
      practiceCap: practiceCapOf(version),
    },
    streak: { current: s.current, longest: s.longest, freezes: s.freezes, maxFreezes: ENGAGEMENT.streak.maxFreezes, securedToday: s.lastGoalDate === today },
    earn: { ...earnTable(version, levelsFor(version).levelForXp(total)), nextTitle: nextTitleOf(levelsFor(version).levelForXp(total)) },
  };
}

/** The current snapshot without awarding anything (or { enabled: false }). */
export async function engagementSnapshot(student: AwardStudent, at = new Date()): Promise<EngagementField> {
  const { enabled, version } = await engagementSettings(student.tuitionId);
  if (!enabled) return { enabled: false };
  const today = istDate(at);
  const eng = await ensureEngagement(student, today);
  const day = await DailyActivity.findOne({ studentId: str(student._id), date: today }).lean<DailyActivityDoc>();
  return { enabled: true, xpAwarded: 0, duplicate: false, me: snapshotOf(eng, day, today, version) };
}

/** Counts `day` as a streak day for the student (after the roll to the same day). */
async function markDay(eng: StudentEngagementDoc, day: string) {
  return updateStreak(eng, (s) => markStreakDay(s, day));
}

export async function award(input: AwardInput): Promise<EngagementField> {
  const { student } = input;
  const { enabled, version } = await engagementSettings(student.tuitionId);
  if (!enabled) return { enabled: false };
  const levels = levelsFor(version);
  const at = input.at ?? new Date();
  const today = istDate(at);
  const studentId = str(student._id);

  // A replay: answer with the current state, change nothing (not even the speed guard).
  if (await XpEvent.exists({ key: input.key })) return { ...(await engagementSnapshot(student, at)), duplicate: true } as EngagementField;

  let eng = await ensureEngagement(student, today);
  const levelBefore = levels.levelForXp(eng.totalXp ?? 0);
  const bestBefore = levels.levelForXp(Math.max(eng.peakXp ?? 0, eng.totalXp ?? 0));
  const last = eng.lastAnswerAt;
  const context: XpContext = { version, level: levelBefore, msSinceLastAnswer: last && at.getTime() >= last.getTime() ? at.getTime() - last.getTime() : null };
  const decision: XpDecision = typeof input.xp === "function" ? input.xp(context) : { xp: input.xp };
  const rounded = Math.round(decision.xp) || 0;
  const base = input.signed ? rounded : Math.max(0, rounded);
  let xp = base;
  const breakdown: Record<string, unknown> = { ...decision.breakdown, base };
  if (input.practice) {
    // The guard only ever holds back a gain; a loss still counts as an answer for its timing.
    const guarded = await speedGuard(eng, at, Math.max(0, xp));
    if (xp > 0 && guarded < xp) {
      breakdown.speedGuard = true;
      xp = guarded;
    }
    const sofar = await DailyActivity.findOne({ studentId, date: today }).select("practiceXp").lean<{ practiceXp?: number }>();
    const room = practiceCapOf(version) - (sofar?.practiceXp ?? 0);
    if (input.signed && room <= 0) {
      // The day's practice XP is full: Reels neither add nor take XP until tomorrow.
      if (xp !== 0) breakdown.capped = true;
      xp = 0;
    } else if (xp > 0) {
      const capped = Math.max(0, Math.min(xp, room));
      if (capped < xp) breakdown.capped = true;
      xp = capped;
    }
  }
  // A loss never takes the total below 0.
  const totalBefore = Math.max(0, eng.totalXp ?? 0);
  if (xp < 0 && -xp > totalBefore) {
    breakdown.floored = true;
    xp = totalBefore > 0 ? -totalBefore : 0;
  }
  const hour = istHour(at);
  const lateNight = hour >= ENGAGEMENT.lateNight.fromHour && hour < ENGAGEMENT.lateNight.toHour;

  try {
    await XpEvent.create({
      key: input.key, studentId, tuitionId: str(student.tuitionId), batchId: str(student.batchId),
      kind: input.kind, xp, date: today, weekKey: istWeekKey(at), league: !lateNight, practice: !!input.practice,
      meta: input.meta ?? {}, rulesVersion: version, breakdown, at,
    });
  } catch (e) {
    if (isDuplicateKey(e)) return { ...(await engagementSnapshot(student, at)), duplicate: true } as EngagementField;
    throw e;
  }

  const inc: Record<string, number> = { xp };
  if (input.practice) inc.practiceXp = xp;
  if (input.counts?.question) inc.questions = 1;
  if (input.counts?.correct) inc.correct = 1;
  if (input.counts?.fixed) inc.mistakesFixed = 1;
  const testDay = !!input.streakDate && input.streakDate === today;
  const dayUpdate = {
    $inc: inc,
    $setOnInsert: { tuitionId: str(student.tuitionId), batchId: str(student.batchId), goalXp: goalXpOf(eng.goal), firstAt: at },
    $set: { lastAt: at, ...(testDay ? { testDay: true } : {}) },
  };
  let day: DailyActivityDoc;
  try {
    day = (await DailyActivity.findOneAndUpdate({ studentId, date: today }, dayUpdate, { upsert: true, returnDocument: "after" })) as DailyActivityDoc;
  } catch (e) {
    if (!isDuplicateKey(e)) throw e; // a concurrent first award of the day created the row
    day = (await DailyActivity.findOneAndUpdate({ studentId, date: today }, dayUpdate, { returnDocument: "after" })) as DailyActivityDoc;
  }
  // A loss never takes the day below 0.
  if (xp < 0 && ((day.xp ?? 0) < 0 || (day.practiceXp ?? 0) < 0)) {
    await Promise.all([
      DailyActivity.updateOne({ _id: day._id, xp: { $lt: 0 } }, { $set: { xp: 0 } }),
      DailyActivity.updateOne({ _id: day._id, practiceXp: { $lt: 0 } }, { $set: { practiceXp: 0 } }),
    ]);
    day = ((await DailyActivity.findById(day._id)) as DailyActivityDoc | null) ?? day;
  }

  // The weekly leaderboards: league XP only (not late night), losses too. A failure here never loses the award.
  if (xp !== 0 && !lateNight) {
    try {
      await addLeagueXp({ studentId: studentId!, tuitionId: str(student.tuitionId)!, boards: await boardsOf(studentId!, str(student.tuitionId)!), weekKey: istWeekKey(at), xp, at, hidden: !!eng.leagueHidden });
    } catch (error) {
      console.error("[engagement] league update failed", error);
    }
  }

  if (xp > 0) {
    eng = (await StudentEngagement.findOneAndUpdate({ _id: eng._id }, { $inc: { totalXp: xp } }, { returnDocument: "after" })) as StudentEngagementDoc;
    const level = levels.levelForXp(eng.totalXp);
    if (level > (eng.level ?? 1)) eng = (await StudentEngagement.findOneAndUpdate({ _id: eng._id }, { $max: { level } }, { returnDocument: "after" })) as StudentEngagementDoc;
  } else if (xp < 0) {
    // peakXp keeps the highest total before a loss, so winning a lost level back isn't a new level-up.
    eng = (await StudentEngagement.findOneAndUpdate({ _id: eng._id }, { $inc: { totalXp: xp }, $max: { peakXp: totalBefore } }, { returnDocument: "after" })) as StudentEngagementDoc;
    if ((eng.totalXp ?? 0) < 0) {
      // Two losses at once: the floor holds.
      await StudentEngagement.updateOne({ _id: eng._id, totalXp: { $lt: 0 } }, { $set: { totalXp: 0 } });
      eng = ((await StudentEngagement.findById(eng._id)) as StudentEngagementDoc | null) ?? eng;
    }
  }

  // The goal counts once per day: only the request that flips goalMet marks the streak.
  if (!day.goalMet && day.xp >= day.goalXp) {
    const flipped = await DailyActivity.findOneAndUpdate({ _id: day._id, goalMet: false }, { $set: { goalMet: true } }, { returnDocument: "after" });
    if (flipped) {
      day = flipped as DailyActivityDoc;
      eng = await markDay(eng, today);
    }
  }
  // Exam-day protection: a test written today keeps the streak even below the goal.
  if (testDay) eng = await markDay(eng, today);

  const me = snapshotOf(eng, day, today, version);
  // A level-up is a level never reached before (a level lost in Reels and won back isn't one).
  const levelUp = me.xp.level > bestBefore ? { from: levelBefore, to: me.xp.level, title: me.xp.title } : null;
  const levelDown = me.xp.level < levelBefore ? { from: levelBefore, to: me.xp.level, title: me.xp.title } : null;
  return { enabled: true, xpAwarded: xp, duplicate: false, me, levelUp, ...(levelDown ? { levelDown } : {}), breakdown };
}

/**
 * The engine behind safeAward. Tests replace engine.award to check that a
 * failing engine never breaks answering, submitting or tests.
 */
export const engine = { award };

/** award() that never throws: a gamification failure is logged and answered with null. */
export async function safeAward(input: AwardInput | null | (() => Promise<AwardInput | null>)): Promise<EngagementField | null> {
  try {
    const resolved = typeof input === "function" ? await input() : input;
    if (!resolved) return null;
    return await engine.award(resolved);
  } catch (error) {
    console.error("[engagement] award failed", error);
    return null;
  }
}
