import { useEffect, useState } from "react";

// Small rules of the web exam (and useNow, a ticking clock), taken from the app
// (pcmb-paper src/screens/student/exam-guard.ts, test-format.ts and
// question-options.ts) so both say and count the same things.

/** The browser clock's error against the server's, taken when the server last answered. Add it to Date.now(). */
export const skewOf = (serverTime: string | undefined, now = Date.now()) => {
  const server = serverTime ? new Date(serverTime).getTime() : NaN;
  return Number.isFinite(server) ? server - now : 0;
};

/**
 * A test's status by the clock now (pcmb-paper test-format.ts statusAt), so a
 * list loaded a while ago still shows a test as open the moment it opens. A
 * test the server already calls closed (the teacher ended it) stays closed.
 */
export function statusAt(test: { opensAt: string; closesAt: string | null; status: "scheduled" | "open" | "closed"; pendingResolution?: boolean }, now = Date.now()): "scheduled" | "open" | "closed" {
  if (new Date(test.opensAt).getTime() > now) return "scheduled";
  if (test.status === "closed") return "closed";
  if (test.pendingResolution) return "open";
  if (test.closesAt && new Date(test.closesAt).getTime() <= now) return "closed";
  return "open";
}

/** "in 5 min", "in 2 h 10 min": for times that are close. */
export function untilLabel(iso: string, now = Date.now()) {
  const minutes = Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 60_000));
  if (minutes < 60) return `in ${minutes} min`;
  const h = Math.floor(minutes / 60);
  return `in ${h} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

/** Re-renders every `ms` so labels and statuses that depend on the time stay current. */
export function useNow(ms = 15_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}

/** Whole seconds left until the deadline by the server's clock, never below zero. */
export const secondsLeft = (deadline: string, skewMs: number, now = Date.now()) =>
  Math.max(0, Math.round((new Date(deadline).getTime() - (now + skewMs)) / 1000));

export type CellStatus = "not-visited" | "not-answered" | "answered" | "marked" | "answered-marked";

/** One question's palette status. */
export function cellStatus(answered: boolean, marked: boolean, visited: boolean): CellStatus {
  if (answered) return marked ? "answered-marked" : "answered";
  if (marked) return "marked";
  return visited ? "not-answered" : "not-visited";
}

/** Counts for the submit confirmation. */
export function examCounts(statuses: CellStatus[]) {
  const answered = statuses.filter((s) => s === "answered" || s === "answered-marked").length;
  return {
    answered,
    unanswered: statuses.length - answered,
    marked: statuses.filter((s) => s === "marked" || s === "answered-marked").length,
    notVisited: statuses.filter((s) => s === "not-visited").length,
  };
}

/** "42:10", or "1:02:03" from an hour up. */
export function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** "4 minutes 32 seconds", for screen readers. */
export function spokenDuration(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const part = (n: number, unit: string) => (n ? `${n} ${unit}${n === 1 ? "" : "s"}` : null);
  return [part(Math.floor(s / 3600), "hour"), part(Math.floor((s % 3600) / 60), "minute"), part(s % 60, "second")].filter(Boolean).join(" ") || "0 seconds";
}

const DAY = 24 * 60 * 60 * 1000;
const timeOf = (d: Date) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "today, 4:30 PM", "tomorrow, 9:00 AM" or "Mon, 3 Nov, 9:00 AM". */
export function whenLabel(iso: string, now = Date.now()) {
  const d = new Date(iso);
  const days = Math.round((startOfDay(d) - startOfDay(new Date(now))) / DAY);
  if (days === 0) return `today, ${timeOf(d)}`;
  if (days === 1) return `tomorrow, ${timeOf(d)}`;
  if (days === -1) return `yesterday, ${timeOf(d)}`;
  return `${d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}, ${timeOf(d)}`;
}

/** "+4 / −1", the marks for one question. */
export const marksLabel = (marks: number, negative: number) => `+${marks}${negative ? ` / −${negative}` : ""}`;

/** Score as a whole percent of the maximum (can be negative with negative marking). */
export const percentOf = (score: number, maxScore: number) => (maxScore > 0 ? Math.round((score / maxScore) * 100) : 0);

// ─── Options (pcmb-paper question-options.ts) ───────────────────────────────

export const OPTION_KEYS = ["A", "B", "C", "D"] as const;
export type OptionKey = (typeof OPTION_KEYS)[number];
export const MISSING_OPTION_NOTE = "Option text missing (your teacher will check this question)";

export interface OptionSource {
  optionA?: string;
  optionB?: string;
  optionC?: string;
  optionD?: string;
  optionDiagramUrls?: Partial<Record<OptionKey, string[]>>;
}

/**
 * The option rows a multiple-choice question shows: every option up to the last
 * with text or a figure (so True/False keeps A and B), the keyed one when
 * revealed, and A–D when none has text. Empty ones are marked `missing`.
 */
export function optionSlots(question: OptionSource, revealedKey?: string | null): { key: OptionKey; text: string; figures: string[]; missing: boolean }[] {
  const all = OPTION_KEYS.map((key) => {
    const text = question[`option${key}`] ?? "";
    const figures = question.optionDiagramUrls?.[key] ?? [];
    return { key, text, figures, missing: !text.trim() && !figures.length };
  });
  let last = -1;
  all.forEach((o, i) => {
    if (!o.missing) last = i;
  });
  const keyed = OPTION_KEYS.indexOf((revealedKey ?? "").trim().toUpperCase() as OptionKey);
  const end = last < 0 ? OPTION_KEYS.length - 1 : Math.max(last, keyed);
  return all.slice(0, end + 1);
}

/** "2", "2.0" and " 2 " are the same answer; text answers compare as written. */
export function sameNumber(a: string, b: string) {
  const x = a.trim();
  const y = b.trim();
  if (!x || !y) return false;
  return x === y || (Number.isFinite(Number(x)) && Number.isFinite(Number(y)) && Number(x) === Number(y));
}
