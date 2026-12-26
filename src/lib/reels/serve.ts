import { Types } from "mongoose";
import type { Session } from "@/lib/auth";
import { buildCompanion } from "@/lib/ai-learning/companion.mjs";
import { learningQualityFilter } from "@/lib/ai-learning/practice-policy";
import { personalProfile } from "@/lib/ai-learning/profiles.mjs";
import { connectDB } from "@/lib/db";
import { effectiveDifficulty } from "@/lib/difficulty/calibrate";
import { engagementSnapshot, safeAward, studentOf, type EngagementField } from "@/lib/engagement/award";
import { HttpError, isObjectId, notFound } from "@/lib/http";
import { cleanAnswer, isCorrect } from "@/lib/marking";
import { practiceBankOf, pyqFilter } from "@/lib/pyq";
import { latestTestFocus } from "@/lib/quest-ai/test-insights";
import {
  FALLBACK,
  REELS,
  WHY,
  bandOf,
  clockOf,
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
  standardsFor,
  startRating,
  subjectWeight,
  targetRating,
  topicKey,
  weightedOrder,
  windowsAround,
  xpTable,
  type Band,
} from "@/lib/reels/rules";
import { programOf, programSubjects, type QuestionBank, type SchoolSubject } from "@/lib/school";
import { schoolSubjectOf } from "@/lib/topic-stats";
import PracticeAnswer from "@/models/PracticeAnswer";
import Question from "@/models/Question";
import ReelProfile, { type ReelPlan, type ReelRating } from "@/models/ReelProfile";
import ReelServe, { type ReelKind, type ReelOutcome, type ReelStatus } from "@/models/ReelServe";
import SyllabusProgress from "@/models/SyllabusProgress";
import XpEvent from "@/models/XpEvent";

// Question Reels against the bank: which question comes next (lib/reels/rules.ts says how),
// the server's 60-second clock, and the answer: checked here, kept as topic practice and paid
// in XP that can go down (lib/engagement/award.ts, `signed`). Students only; every call is
// about the logged-in student's own reels.

/** The server's clock and dice: tests move the time and fix the order. */
export const reelsEnv = { now: () => new Date(), random: () => Math.random() };

type Oid = Types.ObjectId;

interface Serve {
  _id: Oid;
  questionId: Oid;
  subject: string;
  standard: string;
  chapter: string;
  topic: string;
  kind: ReelKind;
  difficulty: string;
  questionRating: number;
  studentRating: number;
  status: ReelStatus;
  servedAt: Date;
  runStartedAt: Date | null;
  usedMs: number;
  leaves: number;
  outcome: ReelOutcome | null;
  selected: string | null;
  correct: boolean | null;
  ms: number | null;
  fast: boolean;
  xpPlanned: number | null;
  xp: number | null;
  applied: boolean;
  settledAt: Date | null;
}

interface Profile {
  _id: Oid;
  ratings: ReelRating[];
  slot: number;
  wrongRun: number;
  rightRun: number;
  bestRun: number;
  answered: number;
  correct: number;
  plan: ReelPlan | null;
  planAt: Date | null;
}

/** A question as a card shows it: never its answer or solution. */
interface CardRow {
  _id: Oid;
  subject: string;
  standard: string;
  chapter: string;
  topic: string;
  source?: string;
  questionText?: string;
  optionA?: string;
  optionB?: string;
  optionC?: string;
  optionD?: string;
  answerType: string;
  diagramUrls?: string[];
  optionDiagramUrls?: { A: string[]; B: string[]; C: string[]; D: string[] };
  difficulty?: string | null;
  calibration?: { calibrated?: boolean; solveRate?: number; difficulty?: string } | null;
}

/** What checking an answer needs. */
interface AnswerRow {
  _id: Oid;
  subject: string;
  standard: string;
  chapter: string;
  topic: string;
  answerType: string;
  correctAnswer: string;
  explanation?: string;
  explanationDiagramUrls?: string[];
}

export interface ReelCard {
  id: string;
  kind: ReelKind;
  /** Why it came up: "Your weak topic", "A mistake to fix", … */
  why: string;
  status: "ready" | "live" | "paused";
  /** Time left on the server's clock. */
  msLeft: number;
  limitMs: number;
  /** Set aside before (it has no speed bonus). */
  leaves: number;
  subject: string;
  standard: string;
  chapter: string;
  topic: string;
  difficulty: Band;
  xp: ReturnType<typeof xpTable>;
  question: {
    questionText: string;
    optionA: string;
    optionB: string;
    optionC: string;
    optionD: string;
    answerType: string;
    diagramUrls: string[];
    optionDiagramUrls: { A: string[]; B: string[]; C: string[]; D: string[] };
    source: string;
  };
}

export interface ReelStats {
  answered: number;
  correct: number;
  rightRun: number;
  bestRun: number;
}

export interface ReelResult {
  id: string;
  status: "done";
  outcome: ReelOutcome;
  correct: boolean | null;
  selected: string | null;
  correctAnswer: string;
  explanation: string;
  explanationDiagramUrls: string[];
  /** Time taken by the server's clock. */
  ms: number;
  fast: boolean;
  /** XP it moved after the day's cap and the floor; null when XP is off for the tuition (or wasn't saved). */
  xp: number | null;
  /** What the rules make it worth. */
  planned: number;
  /** The 3rd miss in a row: the reels waiting were replaced by easier ones; ask for new ones. */
  requeue: boolean;
  engagement: EngagementField | null;
  stats: ReelStats;
}

const CARD_FIELDS = ["subject", "standard", "chapter", "topic", "source", "questionText", "optionA", "optionB", "optionC", "optionD", "answerType", "diagramUrls", "optionDiagramUrls", "difficulty", "calibration"];
const PROJECT = Object.fromEntries(CARD_FIELDS.map((f) => [f, 1]));
const ANSWER_FIELDS = "subject standard chapter topic answerType correctAnswer explanation explanationDiagramUrls";
/** Complete questions only: an MCQ with its options and key, or a numerical answer; the figure when the text points to one. */
const COMPLETE = { $expr: learningQualityFilter(null).$expr };

const oid = (id: unknown) => new Types.ObjectId(String(id));
const isDuplicateKey = (e: unknown) => (e as { code?: number })?.code === 11000;
const NO_OPTIONS = { A: [], B: [], C: [], D: [] };

// ─── The student's profile and study plan ──────────────────────────────────

async function profileOf(session: Session): Promise<Profile> {
  const studentId = session.user._id;
  try {
    return (await ReelProfile.findOneAndUpdate({ studentId }, { $setOnInsert: { studentId, tuitionId: session.tuitionId } }, { upsert: true, returnDocument: "after" }).lean<Profile>())!;
  } catch (e) {
    if (!isDuplicateKey(e)) throw e; // two first requests at once: the other one made it
    return (await ReelProfile.findOne({ studentId }).lean<Profile>())!;
  }
}

const subjectsOf = (session: Session): string[] => programSubjects(programOf(session.user));

/** The weak and strong topics from AI Learning, built again every half hour. */
async function planOf(session: Session, profile: Profile, now: Date): Promise<ReelPlan> {
  const subjects = subjectsOf(session);
  if (profile.plan && profile.planAt && now.getTime() - new Date(profile.planAt).getTime() < REELS.planMs) return profile.plan;
  try {
    // As the AI Learning companion builds it (lib/ai-learning/handler.ts), the latest test's weak topics first.
    const { connection } = await connectDB();
    let learning = await personalProfile(connection, session);
    if (learning && connection.db) learning = { ...(learning as object), testFocus: await latestTestFocus(connection.db, session.userId) } as typeof learning;
    const plan = planFrom(learning ? buildCompanion(learning) : null, subjects);
    await ReelProfile.updateOne({ _id: profile._id }, { $set: { plan, planAt: now } });
    return plan;
  } catch (error) {
    console.error("[reels] the study plan failed", error);
    // The last plan (or none) for now; another try in 5 minutes, not on every swipe.
    const plan = profile.plan ?? planFrom(null, subjects);
    await ReelProfile.updateOne({ _id: profile._id }, { $set: { plan, planAt: new Date(now.getTime() - REELS.planMs + 5 * 60_000) } });
    return plan;
  }
}

// ─── Picking the next question ─────────────────────────────────────────────

interface Due {
  questionId: Oid;
  subject: string;
  chapter: string;
  topic: string;
}

interface Taught {
  subject: string;
  standard: string;
  chapter: string;
  topic: string;
}

interface Place {
  subject: string;
  chapter: string;
  topic: string;
}

interface Context {
  bank: QuestionBank;
  subjects: string[];
  standards: string[] | null;
  /** The student's rating per subject (a new subject starts by its lean in AI Learning). */
  ratings: Map<string, number>;
  plan: ReelPlan;
  wrongRun: number;
  /** Waiting or just picked: never twice in the queue. */
  taken: Oid[];
  /** Shown in Reels in the last 14 days. */
  recent: Oid[];
  /** Answered in practice or Reels. */
  answered: Oid[];
  due: Due[];
  taught: Taught[];
  /** The reel served last: the next is never from the same topic. */
  last: Place | null;
  random: () => number;
}

const ratingOf = (ctx: Context, subject: string) => ctx.ratings.get(subject) ?? REELS.rating.start;
const sameTopic = (a: { subject: string; chapter: string; topic?: string | null }, last: Place | null) => !!last && topicKey(a) === topicKey(last);
const placeOf = (t: { chapter: string; topic?: string | null; standard?: string | null }) => [
  { chapter: t.chapter },
  ...(t.topic ? [{ topic: t.topic }] : []),
  ...(t.standard ? [{ standard: t.standard }] : []),
];

/** The student's bank in a subject: complete past-year questions of their classes, and more conditions. */
function poolOf(ctx: Context, subject: string, ...extra: Record<string, unknown>[]): Record<string, unknown> {
  return { $and: [pyqFilter(ctx.bank, subject as SchoolSubject), COMPLETE, ...(ctx.standards ? [{ standard: { $in: ctx.standards } }] : []), ...extra] };
}

async function sample(match: Record<string, unknown>): Promise<CardRow | null> {
  const [row] = await Question.aggregate<CardRow>([{ $match: match }, { $sample: { size: 1 } }, { $project: PROJECT }]);
  return row ?? null;
}

/** A question in the subject (and place) not in `avoid`, rated as near the aim as there is. */
async function nearest(ctx: Context, subject: string, where: Record<string, unknown>[], target: number, avoid: Oid[]): Promise<CardRow | null> {
  for (const window of windowsAround(target)) {
    const rated = window ? ratingFilter(window[0], window[1]) : {};
    if (rated === null) continue;
    const q = await sample(poolOf(ctx, subject, ...where, rated, { _id: { $nin: avoid } }));
    if (q) return q;
  }
  return null;
}

/** One kind's question. `aim` is the kind the mix asked for (a stretch that falls back keeps its aim). */
async function tryKind(ctx: Context, kind: ReelKind, aim: ReelKind, avoid: Oid[]): Promise<CardRow | null> {
  if (kind === "due") {
    // Oldest first; one from the topic just shown only when nothing else is due.
    const taken = new Set(ctx.taken.map(String));
    const open = ctx.due.filter((d) => !taken.has(String(d.questionId)) && ctx.subjects.includes(d.subject));
    for (const d of [...open.filter((d) => !sameTopic(d, ctx.last)), ...open.filter((d) => sameTopic(d, ctx.last))].slice(0, 6)) {
      const q = await sample(poolOf(ctx, d.subject, { _id: d.questionId }));
      if (q) return q;
    }
    return null;
  }
  if (kind === "weak" || kind === "stretch") {
    const list = (kind === "weak" ? ctx.plan.weak : ctx.plan.strong).filter((t) => ctx.subjects.includes(t.subject) && !sameTopic(t, ctx.last));
    for (const t of weightedOrder(list, (t) => (t.focus ? 2 : 1), ctx.random).slice(0, 3)) {
      const target = targetRating({ rating: ratingOf(ctx, t.subject), kind, understanding: t.understanding, wrongRun: ctx.wrongRun });
      const q = await nearest(ctx, t.subject, placeOf(t), target, avoid);
      if (q) return q;
    }
    return null;
  }
  if (kind === "class") {
    const list = ctx.taught.filter((t) => ctx.subjects.includes(t.subject) && !sameTopic(t, ctx.last)).slice(0, 15);
    for (const t of weightedOrder(list, () => 1, ctx.random).slice(0, 3)) {
      const target = targetRating({ rating: ratingOf(ctx, t.subject), kind, wrongRun: ctx.wrongRun });
      const q = await nearest(ctx, t.subject, placeOf(t), target, avoid);
      if (q) return q;
    }
    return null;
  }
  // Mixed: any topic of a subject; weaker subjects come up more often.
  for (const subject of weightedOrder(ctx.subjects, (s) => subjectWeight(ratingOf(ctx, s), ctx.last?.subject === s), ctx.random)) {
    const target = targetRating({ rating: ratingOf(ctx, subject), kind: aim === "stretch" ? "stretch" : "mixed", wrongRun: ctx.wrongRun });
    const notLast = ctx.last && ctx.last.subject === subject ? [{ $nor: [{ chapter: ctx.last.chapter, topic: ctx.last.topic }] }] : [];
    const q = await nearest(ctx, subject, notLast, target, avoid);
    if (q) return q;
  }
  return null;
}

/** The next reel of a kind, falling back when it has nothing: in the end any question not waiting already. */
async function pickOne(ctx: Context, kind: ReelKind): Promise<{ kind: ReelKind; q: CardRow } | null> {
  const fresh = [...ctx.taken, ...ctx.recent, ...ctx.answered];
  for (const k of FALLBACK[kind]) {
    const q = await tryKind(ctx, k, kind, fresh);
    if (q) return { kind: k, q };
  }
  // Every new question is used up: answered ones come back, then ones shown lately.
  for (const avoid of [[...ctx.taken, ...ctx.recent], ctx.taken]) {
    const q = await tryKind(ctx, "mixed", kind, avoid);
    if (q) return { kind: "mixed", q };
  }
  return null;
}

/** Mistakes (latest answer wrong) whose wait is over: 1 day, then 3, then 7 after each miss. */
async function dueOf(studentId: Oid, wrong: (Due & { answeredAt: Date })[], now: Date): Promise<Due[]> {
  if (!wrong.length) return [];
  const history = await ReelServe.aggregate<{ _id: Oid; last: Date; returns: number }>([
    { $match: { studentId: oid(studentId), questionId: { $in: wrong.map((w) => oid(w.questionId)) } } },
    {
      $group: {
        _id: "$questionId",
        last: { $max: "$servedAt" },
        returns: { $sum: { $cond: [{ $and: [{ $eq: ["$kind", "due"] }, { $in: ["$outcome", ["wrong", "timeout"]] }] }, 1, 0] } },
      },
    },
  ]);
  const seen = new Map(history.map((h) => [String(h._id), h]));
  return wrong
    .filter((w) => {
      const h = seen.get(String(w.questionId));
      return isDue({ answeredAt: new Date(w.answeredAt), lastServedAt: h?.last ?? null, returns: h?.returns ?? 0 }, now);
    })
    .map((w) => ({ questionId: w.questionId, subject: w.subject, chapter: w.chapter, topic: w.topic }));
}

async function contextOf(session: Session, bank: QuestionBank, profile: Profile, now: Date, waiting: Oid[]): Promise<Context> {
  const studentId = session.user._id as Oid;
  const subjects = subjectsOf(session);
  const plan = await planOf(session, profile, now);
  const batchId = session.user.batchId ?? null;
  const [answered, recent, wrong, taught, last] = await Promise.all([
    PracticeAnswer.distinct("questionId", { studentId }) as Promise<Oid[]>,
    ReelServe.distinct("questionId", { studentId, servedAt: { $gte: new Date(now.getTime() - REELS.noRepeatMs) } }) as Promise<Oid[]>,
    PracticeAnswer.find({ studentId, correct: false }).sort({ answeredAt: 1 }).limit(300).select("questionId subject chapter topic answeredAt").lean<(Due & { answeredAt: Date })[]>(),
    batchId ? SyllabusProgress.find({ batchId }).sort({ coveredOn: -1 }).limit(40).select("subject standard chapter topic").lean<Taught[]>() : Promise.resolve([] as Taught[]),
    ReelServe.findOne({ studentId }).sort({ servedAt: -1, _id: -1 }).select("subject chapter topic").lean<Place>(),
  ]);
  const leans = new Map(plan.subjects.map((s) => [s.subject, s.lean]));
  return {
    bank,
    subjects,
    standards: standardsFor(session.user.standard),
    ratings: new Map(subjects.map((s) => [s, profile.ratings?.find((r) => r.subject === s)?.rating ?? startRating(leans.get(s))])),
    plan,
    wrongRun: profile.wrongRun ?? 0,
    taken: [...waiting],
    recent,
    answered,
    due: await dueOf(studentId, wrong, now),
    taught,
    last: last ? { subject: last.subject, chapter: last.chapter, topic: last.topic } : null,
    random: reelsEnv.random,
  };
}

// ─── Cards, stats and progress ─────────────────────────────────────────────

function cardOf(serve: Serve, q: CardRow, now: Date): ReelCard {
  return {
    id: String(serve._id),
    kind: serve.kind,
    why: WHY[serve.kind],
    status: serve.status as ReelCard["status"],
    msLeft: clockOf(serve, now).msLeft,
    limitMs: REELS.limitMs,
    leaves: serve.leaves ?? 0,
    subject: serve.subject,
    standard: serve.standard,
    chapter: serve.chapter,
    topic: serve.topic,
    difficulty: bandOf(serve.difficulty),
    xp: xpTable(serve.difficulty),
    question: {
      questionText: q.questionText ?? "",
      optionA: q.optionA ?? "",
      optionB: q.optionB ?? "",
      optionC: q.optionC ?? "",
      optionD: q.optionD ?? "",
      answerType: q.answerType,
      diagramUrls: q.diagramUrls ?? [],
      optionDiagramUrls: q.optionDiagramUrls ?? NO_OPTIONS,
      source: q.source ?? "",
    },
  };
}

const statsOf = (p: Partial<Profile> | null | undefined): ReelStats => ({ answered: p?.answered ?? 0, correct: p?.correct ?? 0, rightRun: p?.rightRun ?? 0, bestRun: p?.bestRun ?? 0 });

/** The progress header's numbers; null when they can't be read (Reels still work). */
async function progressOf(session: Session, at: Date): Promise<EngagementField | null> {
  try {
    return await engagementSnapshot(studentOf(session), at);
  } catch (error) {
    console.error("[reels] reading the progress failed", error);
    return null;
  }
}

async function ownServe(session: Session, id: unknown): Promise<Serve> {
  if (!isObjectId(id)) throw notFound("This question");
  const serve = await ReelServe.findOne({ _id: id, studentId: session.user._id }).lean<Serve>();
  if (!serve) throw notFound("This question");
  return serve;
}

/** Live reels whose time ran out with no word from the app (it closed or lost them mid-question): gone, no XP change. */
async function dropLost(studentId: Oid, now: Date) {
  const live = await ReelServe.find({ studentId, status: "live" }).select("status usedMs runStartedAt").lean<Serve[]>();
  await Promise.all(
    live.filter((r) => clockOf(r, now).late).map((r) => ReelServe.updateOne({ _id: r._id, status: "live", runStartedAt: r.runStartedAt }, { $set: { status: "dropped", settledAt: now } }))
  );
}

// ─── The routes ────────────────────────────────────────────────────────────

/**
 * GET /api/reels/next: the reels waiting (oldest first), topped up to `count` (at most 3) with
 * new ones, without their answers. { available: false } when the student's program has no
 * question bank, or from 11 PM to 5 AM India time (with when Reels open again); an empty list
 * when every question is used up.
 */
export async function nextReels(session: Session, count: number) {
  const bank = practiceBankOf(session.user);
  if (!bank) return { available: false as const, reason: "no-bank" as const };
  const now = reelsEnv.now();
  // Night: none handed out, waiting or new (a reel already on the phone can still be answered).
  if (isNight(now)) {
    const opensAt = reelsOpenAt(now);
    return { available: false as const, reason: "night" as const, opensAt: opensAt.toISOString(), opensInMs: opensAt.getTime() - now.getTime() };
  }
  const studentId = session.user._id as Oid;
  await dropLost(studentId, now);
  let profile = await profileOf(session);
  // Oldest first; reels served together keep the order they were picked in.
  const waiting = await ReelServe.find({ studentId, status: { $in: ["ready", "live", "paused"] } }).sort({ servedAt: 1, _id: 1 }).lean<Serve[]>();
  const rows = waiting.length ? await Question.find({ _id: { $in: waiting.map((w) => w.questionId) } }).select(CARD_FIELDS.join(" ")).lean<CardRow[]>() : [];
  const byId = new Map(rows.map((q) => [String(q._id), q]));
  const cards: ReelCard[] = [];
  for (const w of waiting) {
    const q = byId.get(String(w.questionId));
    if (q) cards.push(cardOf(w, q, now));
    // Taken out of the bank meanwhile.
    else await ReelServe.updateOne({ _id: w._id }, { $set: { status: "dropped", settledAt: now } });
  }

  const want = Math.min(Math.max(1, Math.floor(count) || 1), REELS.queue);
  if (cards.length < want) {
    const ctx = await contextOf(session, bank, profile, now, waiting.map((w) => w.questionId));
    let made = 0;
    while (cards.length < want) {
      const pick = await pickOne(ctx, slotKind((profile.slot ?? 0) + made, ctx.wrongRun));
      if (!pick) break;
      const { q } = pick;
      const subject = schoolSubjectOf(q.subject);
      const serve = await ReelServe.create({
        studentId,
        tuitionId: session.tuitionId,
        questionId: q._id,
        subject,
        standard: q.standard ?? "",
        chapter: q.chapter ?? "",
        topic: q.topic ?? "",
        kind: pick.kind,
        difficulty: bandOf(effectiveDifficulty(q)),
        questionRating: questionRating(q),
        studentRating: ratingOf(ctx, subject),
        status: "ready",
        servedAt: now,
        expireAt: new Date(now.getTime() + REELS.keepMs),
      });
      made++;
      ctx.taken.push(q._id);
      ctx.last = { subject, chapter: q.chapter ?? "", topic: q.topic ?? "" };
      cards.push(cardOf(serve.toObject() as Serve, q, now));
    }
    if (made) profile = (await ReelProfile.findOneAndUpdate({ _id: profile._id }, { $inc: { slot: made } }, { returnDocument: "after" }).lean<Profile>()) ?? profile;
  }
  return { available: true as const, reels: cards, stats: statsOf(profile), engagement: await progressOf(session, now) };
}

/** Sets a live reel aside: the time so far is kept for when it comes back. */
async function setAside(r: Serve, now: Date): Promise<"paused" | "timeout" | "dropped" | "changed"> {
  const clock = clockOf(r, now);
  const same = { _id: r._id, status: "live", runStartedAt: r.runStartedAt };
  // Lost long ago: no XP change. On screen for the whole minute: timed out (the caller settles it).
  if (clock.late) return (await ReelServe.updateOne(same, { $set: { status: "dropped", settledAt: now } })).modifiedCount ? "dropped" : "changed";
  if (clock.elapsedMs >= REELS.limitMs) return "timeout";
  const res = await ReelServe.updateOne(same, { $set: { status: "paused", usedMs: clock.elapsedMs, runStartedAt: null }, $inc: { leaves: 1 } });
  return res.modifiedCount ? "paused" : "changed";
}

/**
 * POST /api/reels/start: the reel is on screen, so its clock runs (from where it stopped, if it
 * was set aside). Starting a live one again changes nothing; any other live one is set aside.
 */
export async function startReel(session: Session, id: unknown) {
  const now = reelsEnv.now();
  let serve = await ownServe(session, id);
  const others = await ReelServe.find({ studentId: session.user._id, status: "live", _id: { $ne: serve._id } }).lean<Serve[]>();
  for (const other of others) if ((await setAside(other, now)) === "timeout") await settle(session, other, { outcome: "timeout", selected: null, correct: null }, now);

  if (serve.status === "ready" || serve.status === "paused") {
    const live = await ReelServe.findOneAndUpdate({ _id: serve._id, status: serve.status }, { $set: { status: "live", runStartedAt: now } }, { returnDocument: "after" }).lean<Serve>();
    if (live) return { id: String(serve._id), status: "live" as const, msLeft: clockOf(live, now).msLeft };
    serve = await ownServe(session, id); // changed meanwhile: answer with what it is now
  }
  if (serve.status === "live") {
    if (!clockOf(serve, now).late) return { id: String(serve._id), status: "live" as const, msLeft: clockOf(serve, now).msLeft };
    await ReelServe.updateOne({ _id: serve._id, status: "live", runStartedAt: serve.runStartedAt }, { $set: { status: "dropped", settledAt: now } });
    return { id: String(serve._id), status: "dropped" as const, msLeft: 0 };
  }
  if (serve.status === "done") return { id: String(serve._id), status: "done" as const, msLeft: 0, result: await finish(session, serve) };
  return { id: String(serve._id), status: serve.status, msLeft: 0 };
}

/**
 * POST /api/reels/leave: the student left the reel mid-question (another tab, the app in the
 * background). It's set aside with no XP change and comes back with the time it had left.
 */
export async function leaveReel(session: Session, id: unknown) {
  const now = reelsEnv.now();
  const serve = await ownServe(session, id);
  if (serve.status === "live" && (await setAside(serve, now)) === "timeout") {
    return { id: String(serve._id), status: "done" as const, msLeft: 0, result: await settle(session, serve, { outcome: "timeout", selected: null, correct: null }, now) };
  }
  const after = await ownServe(session, id);
  return { id: String(after._id), status: after.status, msLeft: clockOf(after, now).msLeft };
}

/**
 * POST /api/reels/answer { id, selected } or { id, outcome: "skip" | "timeout" }. Checked on
 * the server's clock: an answer more than 5 s past the minute counts as timed out. Answering
 * again returns the first result and changes nothing.
 */
export async function answerReel(session: Session, body: Record<string, unknown>): Promise<ReelResult> {
  const now = reelsEnv.now();
  const serve = await ownServe(session, body.id);
  if (serve.status === "done") return finish(session, serve);
  if (serve.status === "dropped") throw new HttpError(409, "This question was set aside. Swipe up for the next one.");
  const outcome = body.outcome ?? null;
  if (outcome !== null && outcome !== "skip" && outcome !== "timeout") throw new HttpError(400, "Send an answer, a skip or a time-out.");
  const q = await Question.findById(serve.questionId).select(ANSWER_FIELDS).lean<AnswerRow>();
  if (!q) {
    await ReelServe.updateOne({ _id: serve._id, status: serve.status }, { $set: { status: "dropped", settledAt: now } });
    throw new HttpError(409, "This question is no longer in the bank. Swipe up for the next one.");
  }
  if (outcome === "skip") {
    // Past the minute and its grace, a skip can't dodge the time-out.
    const verdict = serve.status === "live" && clockOf(serve, now).late ? "timeout" : "skip";
    return settle(session, serve, { outcome: verdict, selected: null, correct: null }, now, q);
  }
  if (serve.status !== "live") throw new HttpError(409, "This question isn't on screen. Open it again to answer it.");
  if (outcome === "timeout" || clockOf(serve, now).late) return settle(session, serve, { outcome: "timeout", selected: null, correct: null }, now, q);
  // Only text or a number is an answer: an object, a list or true would be read as text and marked.
  const raw = body.selected;
  const selected = typeof raw === "string" || (typeof raw === "number" && Number.isFinite(raw)) ? cleanAnswer(q, raw) : null;
  if (selected === null) throw new HttpError(400, q.answerType === "Numerical" ? "Enter your answer." : "Pick an option.");
  const correct = isCorrect(q, selected);
  if (correct === null) throw new HttpError(400, "This question has no answer key to check against.");
  return settle(session, serve, { outcome: correct ? "right" : "wrong", selected, correct }, now, q);
}

/** Closes a reel once (the first request wins), then saves what it means. */
async function settle(session: Session, serve: Serve, verdict: { outcome: ReelOutcome; selected: string | null; correct: boolean | null }, now: Date, q?: AnswerRow | null): Promise<ReelResult> {
  const clock = clockOf(serve, now);
  const ms = Math.min(clock.elapsedMs, REELS.limitMs + REELS.graceMs);
  const fast = verdict.outcome === "right" && isFast(clock.elapsedMs, serve.leaves ?? 0);
  const done = await ReelServe.findOneAndUpdate(
    { _id: serve._id, status: serve.status, usedMs: serve.usedMs, runStartedAt: serve.runStartedAt },
    { $set: { status: "done", outcome: verdict.outcome, selected: verdict.selected, correct: verdict.correct, ms, fast, xpPlanned: reelXp(serve.difficulty, verdict.outcome, fast), settledAt: now, runStartedAt: null } },
    { returnDocument: "after" }
  ).lean<Serve>();
  if (done) return finish(session, done, q);
  const again = await ReelServe.findById(serve._id).lean<Serve>();
  if (again?.status === "done") return finish(session, again, q);
  throw new HttpError(409, "This question changed while it was being answered. Try again.");
}

/**
 * A closed reel's answer kept as topic practice, its rating and its XP, each once (a retry
 * finishes what a failed request left), then the result with the answer and the solution.
 */
async function finish(session: Session, serve: Serve, q?: AnswerRow | null): Promise<ReelResult> {
  const question = q ?? (await Question.findById(serve.questionId).select(ANSWER_FIELDS).lean<AnswerRow>());
  const at = serve.settledAt ? new Date(serve.settledAt) : reelsEnv.now();
  let engagement: EngagementField | null;
  let requeue = false;
  let xp = serve.xp;
  if (!serve.applied) {
    if ((serve.outcome === "right" || serve.outcome === "wrong") && serve.selected && question) {
      // Topic practice: weak and strong topics, AI Learning and Mr. Owl learn from it.
      await PracticeAnswer.updateOne(
        { studentId: session.user._id, questionId: serve.questionId },
        { $set: { tuitionId: session.tuitionId, subject: schoolSubjectOf(question.subject), standard: question.standard, chapter: question.chapter, topic: question.topic, selected: serve.selected, correct: !!serve.correct, answeredAt: at } },
        { upsert: true }
      );
    }
    if ((await ReelServe.updateOne({ _id: serve._id, rated: { $ne: true } }, { $set: { rated: true } })).modifiedCount) requeue = await rate(session, serve);
    const key = `reel:${String(serve._id)}`;
    engagement = await safeAward({
      student: studentOf(session),
      kind: `reel.${serve.outcome}`,
      key,
      xp: serve.xpPlanned ?? 0,
      signed: true,
      practice: true,
      at,
      counts: { question: serve.outcome !== "skip", correct: serve.outcome === "right" },
      meta: { reelId: String(serve._id), questionId: String(serve.questionId), subject: serve.subject, chapter: serve.chapter, topic: serve.topic, difficulty: serve.difficulty, kind: serve.kind, outcome: serve.outcome, ms: serve.ms },
    });
    if (engagement) {
      if (engagement.enabled && engagement.duplicate) {
        // Another request for this reel paid it first (a double tap, a retry): report what that one applied.
        const paid = await XpEvent.findOne({ key }).select("xp breakdown").lean<{ xp: number; breakdown?: Record<string, unknown> }>();
        xp = paid?.xp ?? 0;
        if (paid?.breakdown) engagement = { ...engagement, breakdown: paid.breakdown };
      } else {
        xp = engagement.enabled ? engagement.xpAwarded : null;
      }
      // Kept once: a request that comes second never writes over the first one's XP.
      await ReelServe.updateOne({ _id: serve._id, applied: { $ne: true } }, { $set: { applied: true, xp } });
    }
  } else {
    const now = await progressOf(session, reelsEnv.now());
    engagement = now && now.enabled ? { ...now, duplicate: true } : now;
  }
  const profile = await ReelProfile.findOne({ studentId: session.user._id }).lean<Profile>();
  return {
    id: String(serve._id),
    status: "done",
    outcome: serve.outcome!,
    correct: serve.correct,
    selected: serve.selected,
    correctAnswer: question?.correctAnswer ?? "",
    explanation: question?.explanation ?? "",
    explanationDiagramUrls: question?.explanationDiagramUrls ?? [],
    ms: serve.ms ?? 0,
    fast: !!serve.fast,
    xp,
    planned: serve.xpPlanned ?? 0,
    requeue,
    engagement,
    stats: statsOf(profile),
  };
}

/** The answer moves the subject's rating and the runs. The 3rd miss in a row clears the waiting reels for easier ones (true). */
async function rate(session: Session, serve: Serve): Promise<boolean> {
  const profile = await profileOf(session);
  const outcome = serve.outcome!;
  const ratings = (profile.ratings ?? []).map((r) => ({ subject: r.subject, rating: r.rating, answers: r.answers ?? 0 }));
  const i = ratings.findIndex((r) => r.subject === serve.subject);
  const before = i >= 0 ? ratings[i] : { subject: serve.subject, rating: serve.studentRating, answers: 0 };
  const after = { subject: serve.subject, ...rateAnswer(before, serve.questionRating, outcome) };
  if (i >= 0) ratings[i] = after;
  else ratings.push(after);
  const right = outcome === "right";
  const missed = outcome === "wrong" || outcome === "timeout";
  const wrongRun = missed ? (profile.wrongRun ?? 0) + 1 : right ? 0 : profile.wrongRun ?? 0;
  const rightRun = right ? (profile.rightRun ?? 0) + 1 : missed ? 0 : profile.rightRun ?? 0;
  await ReelProfile.updateOne(
    { _id: profile._id },
    {
      $set: { ratings, wrongRun, rightRun, bestRun: Math.max(profile.bestRun ?? 0, rightRun) },
      $inc: { answered: outcome === "skip" ? 0 : 1, correct: right ? 1 : 0, skipped: outcome === "skip" ? 1 : 0, timedOut: outcome === "timeout" ? 1 : 0 },
    }
  );
  if (wrongRun !== REELS.easierAfter) return false;
  // The ones waiting were picked before the misses: never shown, so they simply go.
  await ReelServe.deleteMany({ studentId: session.user._id, status: "ready" });
  return true;
}
