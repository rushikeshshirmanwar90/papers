"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, OwlImage, type IconName, type OwlMood } from "./Icon";

// The question screen's pieces in the app's owl look (pcmb-paper
// src/design/owl-exam.tsx): look only. The runner keeps the logic (saving,
// timers, proctoring) and passes in what to show and what each button does.

const focusRing = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-owl-navy";

export function OwlButton({ label, icon, onClick, tone = "primary", disabled, loading, className = "", type = "button" }: {
  label: string; icon?: IconName; onClick?: () => void; tone?: "primary" | "gold" | "soft" | "ghost"; disabled?: boolean; loading?: boolean; className?: string; type?: "button" | "submit";
}) {
  const tones = {
    primary: "bg-owl-navy text-white hover:bg-[#22305a]",
    gold: "bg-owl-gold text-owl-gold-ink hover:bg-[#f0ab14]",
    soft: "bg-owl-tile text-owl-navy hover:bg-[#f2dcb8]",
    ghost: "border-[1.5px] border-owl-line bg-owl-surface text-owl-ink hover:bg-owl-surface2",
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || loading}
      className={`inline-flex min-h-[48px] items-center justify-center gap-2 rounded-full px-5 font-nunito text-[15px] font-extrabold transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 ${tones[tone]} ${focusRing} ${className}`}
    >
      {loading ? <Icon name="sync" size={17} className="animate-spin" /> : icon ? <Icon name={icon} size={17} /> : null}
      {label}
    </button>
  );
}

export function Chip({ label, tone, icon }: { label: string; tone: "slate" | "gold" | "orange" | "green"; icon?: IconName }) {
  const tones = { slate: "bg-owl-slate-soft text-owl-slate-ink", gold: "bg-owl-gold-soft text-owl-gold-text", orange: "bg-owl-orange-soft text-owl-orange-ink", green: "bg-owl-green-soft text-owl-green-ink" };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-nunito text-xs font-extrabold ${tones[tone]}`}>
      {icon ? <Icon name={icon} size={12} fill={icon === "bookmark"} /> : null}
      {label}
    </span>
  );
}

// ─── Top bar ───────────────────────────────────────────────────────────────

export type SaveLineState = "saved" | "saving" | "offline" | "error";
export type SectionTab = { key: string; label: string; done: number; total: number; active: boolean; onPress: () => void };

/**
 * Surface bar with a 1.5 bottom border: overline and title, the gold timer
 * pill (orange in the last minute), the save line and the "N / total answered"
 * pill that opens the question grid, subject tabs, and the thin gold progress
 * line along the bottom edge.
 */
export function QuestionTopBar({ overline, title, timer, saved, onRetrySave, answered, onOpenPalette, sections, progress, trailing }: {
  overline?: string; title: string;
  timer: { text: string; label: string; urgent: boolean };
  saved: SaveLineState; onRetrySave: () => void;
  answered: { count: number; total: number }; onOpenPalette: () => void;
  sections: SectionTab[]; progress: number; trailing?: ReactNode;
}) {
  const pct = `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%`;
  return (
    <header className="relative shrink-0 border-b-[1.5px] border-owl-line bg-owl-surface">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-2 px-4 pb-3 pt-3 sm:px-6">
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/quest/mark.png" alt="" width={22} height={26} className="hidden sm:block" />
          <div className="min-w-0 flex-1">
            {overline ? <p className="truncate font-nunito text-xs font-extrabold uppercase tracking-[0.7px] text-owl-muted">{overline}</p> : null}
            <h1 className="truncate font-fredoka text-[19px] font-semibold leading-6 text-owl-ink">{title}</h1>
          </div>
          <div role="timer" aria-label={timer.label} className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 ${timer.urgent ? "owl-urgent bg-owl-orange-soft text-owl-orange-ink" : "bg-owl-gold-soft text-owl-gold-text"}`}>
            <Icon name="clock" size={16} />
            <span className="font-nunito text-[15px] font-extrabold tabular-nums">{timer.text}</span>
          </div>
          {trailing}
        </div>
        <div className="flex items-center justify-between gap-3">
          <SaveLine state={saved} onRetry={onRetrySave} />
          <button type="button" onClick={onOpenPalette} aria-label={`All questions, ${answered.count} of ${answered.total} answered`} className={`flex items-center gap-1.5 rounded-full border-[1.5px] border-owl-line bg-owl-surface2 px-3 py-1.5 lg:pointer-events-none ${focusRing}`}>
            <Icon name="grid" size={14} />
            <span className="font-nunito text-xs font-extrabold tabular-nums">{answered.count} / {answered.total} answered</span>
          </button>
        </div>
        {sections.length > 1 ? (
          <div role="tablist" aria-label="Sections" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-0.5">
            {sections.map((s) => (
              <button
                key={s.key}
                type="button"
                role="tab"
                aria-selected={s.active}
                aria-label={`${s.label}, ${s.done} of ${s.total} answered`}
                onClick={s.onPress}
                className={`shrink-0 rounded-full px-3.5 py-1.5 font-nunito text-xs font-extrabold transition-colors ${s.active ? "bg-owl-navy text-white" : "border-[1.5px] border-owl-line bg-owl-surface text-owl-ink hover:bg-owl-surface2"} ${focusRing}`}
              >
                {s.label} · {s.done}/{s.total}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div role="progressbar" aria-label="Answered" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} className="absolute inset-x-0 bottom-[-1.5px] h-[3px] bg-owl-track">
        <div className="owl-progress h-full bg-owl-gold" style={{ width: pct }} />
      </div>
    </header>
  );
}

function SaveLine({ state, onRetry }: { state: SaveLineState; onRetry: () => void }) {
  if (state === "error" || state === "offline") {
    return (
      <button type="button" onClick={onRetry} aria-live="polite" className={`flex items-center gap-1.5 font-nunito text-xs font-extrabold text-owl-orange-ink hover:underline ${focusRing}`}>
        <Icon name="cloudOff" size={14} />
        {state === "offline" ? "Offline · retrying" : "Not saved yet · Retry"}
      </button>
    );
  }
  const saving = state === "saving";
  return (
    <span aria-live="polite" className={`flex items-center gap-1.5 font-nunito text-xs font-extrabold ${saving ? "text-owl-muted" : "text-owl-green-ink"}`}>
      <Icon name={saving ? "sync" : "check"} size={14} className={saving ? "animate-spin [animation-duration:1.6s]" : ""} />
      {saving ? "Saving…" : "All answers saved"}
    </span>
  );
}

// ─── The question page ─────────────────────────────────────────────────────

/** The chips at the top of the question card: "Question N of total" (slate), the marks (gold), "Marked" (orange). */
export function QuestionChips({ number, total, marks, marked, topic }: { number: number; total: number; marks: string; marked: boolean; topic?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 pr-16">
      <Chip label={`Question ${number} of ${total}`} tone="slate" />
      <Chip label={marks} tone="gold" />
      {marked ? <Chip label="Marked" tone="orange" icon="bookmark" /> : null}
      {topic ? <span className="truncate text-xs font-semibold text-owl-muted">{topic}</span> : null}
    </div>
  );
}

/**
 * One question's page: the still reading owl peeking over the card's top-right
 * corner (click: a hop and an exam tip), the question, then its tools.
 * `owl`: "live" shows it, "slot" leaves its place empty (the page-turn copies).
 */
export function QuestionPage({ owl = "live", children, tools }: { owl?: "live" | "slot"; children: ReactNode; tools?: ReactNode }) {
  const [hop, setHop] = useState(0);
  const [tip, setTip] = useState<string | null>(null);
  useEffect(() => {
    if (!tip) return;
    const t = window.setTimeout(() => setTip(null), 3500);
    return () => window.clearTimeout(t);
  }, [tip]);
  return (
    <div className="relative pt-[30px]">
      {children}
      {tools}
      {owl === "live" ? (
        <div className="absolute right-3 top-0 z-[2]">
          <OwlImage
            mood="reading"
            width={66}
            className={`cursor-pointer ${hop ? "owl-hop" : ""}`}
            onClick={() => {
              setHop((n) => n + 1);
              setTip(EXAM_TIPS[Math.floor(Math.random() * EXAM_TIPS.length)]);
            }}
            key={hop}
          />
          {tip ? (
            <div role="status" className="owl-dialog absolute right-0 top-[-6px] w-56 -translate-y-full rounded-2xl border-[1.5px] border-owl-line bg-owl-surface px-3 py-2 text-[13px] font-semibold leading-5 text-owl-ink shadow-owl">
              {tip}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const EXAM_TIPS = [
  "Read every option before you pick one.",
  "Stuck? Mark it for review and come back.",
  "Unsure answers cost marks when there's negative marking.",
  "Your answers save as you go.",
  "Keep an eye on the timer, not the clock on the wall.",
  "Units matter in numerical answers.",
];

/** Under the options: "Mark for review" (orange when on) and "Clear answer". */
export function QuestionTools({ marked, onToggleMark, onClear }: { marked: boolean; onToggleMark: () => void; onClear: (() => void) | null }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <button
        type="button"
        role="checkbox"
        aria-checked={marked}
        onClick={onToggleMark}
        className={`flex min-h-[40px] items-center gap-1.5 rounded-full border-[1.5px] px-4 font-nunito text-sm font-extrabold transition-colors ${marked ? "border-owl-orange bg-owl-orange-soft text-owl-orange-ink" : "border-owl-line bg-owl-surface text-owl-ink hover:bg-owl-surface2"} ${focusRing}`}
      >
        <Icon name="bookmark" size={15} fill={marked} />
        {marked ? "Marked for review" : "Mark for review"}
      </button>
      {onClear ? (
        <button type="button" onClick={onClear} className={`flex min-h-[40px] items-center gap-1.5 rounded-full px-3 font-nunito text-sm font-extrabold text-owl-muted hover:text-owl-ink ${focusRing}`}>
          <Icon name="eraser" size={15} />
          Clear answer
        </button>
      ) : null}
    </div>
  );
}

// ─── Page turn ─────────────────────────────────────────────────────────────

export const PAGE_TURN_MS = 900;
type Turn = { id: number; dir: 1 | -1; from: ReactNode; to: ReactNode };

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Moving between questions turns the page. Clicks are ignored while it turns,
 * and a timer always ends it. With reduced motion there is no turn.
 */
export function useQuestionTurn() {
  const [turn, setTurn] = useState<Turn | null>(null);
  const turning = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const end = useCallback(() => {
    turning.current = false;
    setTurn(null);
  }, []);
  const begin = useCallback((dir: 1 | -1, from: ReactNode, to: ReactNode) => {
    if (reducedMotion()) return;
    turning.current = true;
    setTurn({ id: Date.now(), dir, from, to });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(end, PAGE_TURN_MS + 60);
  }, [end]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { turn, turning, begin };
}

/**
 * Next: the page being left (a still copy) turns away over the new page, which
 * settles in beneath. Previous: the earlier page (a still copy) swings back over
 * a dimming copy of the current one, and the live page takes its place after.
 */
export function QuestionPageTurn({ state, children }: { state: ReturnType<typeof useQuestionTurn>; children: ReactNode }) {
  const { turn } = state;
  if (!turn) return <div className="owl-turn-stage">{children}</div>;
  return (
    <div className="owl-turn-stage pointer-events-none" aria-busy="true">
      {turn.dir === 1 ? (
        <>
          <div className="owl-under-reveal">{children}</div>
          <div key={turn.id} className="owl-turn-leaf next" aria-hidden="true">
            <div className="rounded-[26px] bg-owl-page">{turn.from}</div>
          </div>
        </>
      ) : (
        <>
          <div className="owl-under-dim" aria-hidden="true">{turn.from}</div>
          <div key={turn.id} className="owl-turn-leaf prev" aria-hidden="true">
            <div className="rounded-[26px] bg-owl-page">{turn.to}</div>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Question grid ─────────────────────────────────────────────────────────

export type PaletteCell = { key: number; number: number; state: "answered" | "unanswered" | "unvisited"; marked: boolean; current: boolean; label: string; onPress: () => void };
export type PaletteGroup = { title?: string; cells: PaletteCell[] };

export function PaletteGrid({ groups, counts }: { groups: PaletteGroup[]; counts: { answered: number; unanswered: number; marked: number; notVisited: number } }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="font-nunito text-[13px] font-bold text-owl-ink">
        {counts.answered} answered · {counts.unanswered} not answered · {counts.marked} marked · {counts.notVisited} not visited
      </p>
      {groups.map((g, gi) => (
        <div key={gi} className="flex flex-col gap-2">
          {g.title ? <p className="font-nunito text-xs font-extrabold uppercase tracking-[0.7px] text-owl-muted">{g.title}</p> : null}
          <div className="grid grid-cols-6 gap-2 sm:grid-cols-8 lg:grid-cols-5">
            {g.cells.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={c.onPress}
                aria-label={c.label}
                aria-current={c.current ? "step" : undefined}
                className={`relative flex h-10 items-center justify-center rounded-xl border-[1.5px] font-nunito text-sm font-extrabold tabular-nums transition-colors ${focusRing} ${
                  c.state === "answered" ? "border-owl-gold bg-owl-gold text-owl-gold-ink" : c.state === "unvisited" ? "border-owl-line bg-owl-surface2 text-owl-muted" : "border-owl-line bg-owl-surface text-owl-ink hover:bg-owl-page"
                } ${c.current ? "ring-2 ring-owl-navy ring-offset-1" : ""}`}
              >
                {c.number}
                {c.marked ? <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border-2 border-owl-surface bg-owl-orange text-white"><Icon name="bookmark" size={8} fill strokeWidth={3} /></span> : null}
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="grid grid-cols-2 gap-x-3 gap-y-2 border-t-[1.5px] border-owl-line pt-3 text-[11px] font-semibold text-owl-muted">
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border border-owl-gold bg-owl-gold" />Answered</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border border-owl-line bg-owl-surface" />Not answered</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border border-owl-line bg-owl-surface2" />Not visited</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-full bg-owl-orange" />Marked</span>
      </div>
    </div>
  );
}

/** The question grid as a bottom sheet (phones and tablets): the scrim fades in, the sheet slides up. */
export function PaletteSheet({ onClose, children, footer }: { onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Question palette">
      <div className="owl-scrim absolute inset-0 bg-owl-ink/40" onClick={onClose} />
      <div className="owl-sheet absolute inset-x-0 bottom-0 flex max-h-[82vh] flex-col rounded-t-[28px] bg-owl-surface shadow-2xl">
        <div className="mx-auto mt-2.5 h-1.5 w-10 rounded-full bg-owl-line" />
        <div className="flex items-center justify-between px-5 pb-2 pt-3">
          <h2 className="font-fredoka text-[21px] font-semibold text-owl-ink">All questions</h2>
          <button type="button" onClick={onClose} aria-label="Close" className={`rounded-full border-[1.5px] border-owl-line p-2 hover:bg-owl-surface2 ${focusRing}`}><Icon name="x" size={16} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 pb-4">{children}</div>
        {footer ? <div className="border-t-[1.5px] border-owl-line px-5 py-3">{footer}</div> : null}
      </div>
    </div>
  );
}

// ─── Dialogs and notices ───────────────────────────────────────────────────

/** A centred dialog over a scrim, with an owl above its card when given. */
export function OwlDialog({ owl, title, children, actions, onClose, label }: { owl?: OwlMood; title: string; children?: ReactNode; actions: ReactNode; onClose?: () => void; label?: string }) {
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="alertdialog" aria-modal="true" aria-label={label ?? title}>
      <div className="owl-scrim absolute inset-0 bg-owl-ink/45" onClick={onClose} />
      <div className="owl-dialog relative w-full max-w-md">
        {owl ? <div className="flex justify-center"><OwlImage mood={owl} width={owl === "confused" ? 64 : 96} className="-mb-2 drop-shadow" /></div> : null}
        <div className="rounded-[28px] border-[1.5px] border-owl-line bg-owl-surface p-5 shadow-owl sm:p-6">
          <h2 className="font-fredoka text-[22px] font-semibold leading-7 text-owl-ink">{title}</h2>
          {children ? <div className="mt-2 text-[15px] leading-[22px] text-owl-ink">{children}</div> : null}
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{actions}</div>
        </div>
      </div>
    </div>
  );
}

export function CountTile({ label, value, tone }: { label: string; value: number; tone: "green" | "slate" | "orange" }) {
  const tones = { green: "bg-owl-green-soft text-owl-green-ink", slate: "bg-owl-slate-soft text-owl-slate-ink", orange: "bg-owl-orange-soft text-owl-orange-ink" };
  return (
    <div className={`rounded-2xl px-2 py-3 text-center ${tones[tone]}`}>
      <p className="font-fredoka text-2xl font-semibold tabular-nums">{value}</p>
      <p className="font-nunito text-xs font-extrabold">{label}</p>
    </div>
  );
}

export function Notice({ tone = "info", icon, title, text, onDismiss, live }: { tone?: "info" | "warning" | "danger" | "success"; icon?: IconName; title: string; text?: ReactNode; onDismiss?: () => void; live?: boolean }) {
  const tones = { info: "bg-owl-slate-soft text-owl-slate-ink", warning: "bg-owl-gold-soft text-owl-gold-text", danger: "bg-owl-orange-soft text-owl-orange-ink", success: "bg-owl-green-soft text-owl-green-ink" };
  return (
    <div role={live ? "status" : undefined} aria-live={live ? "polite" : undefined} className={`flex items-start gap-3 rounded-2xl px-4 py-3 ${tones[tone]}`}>
      {icon ? <Icon name={icon} size={18} className="mt-0.5" /> : null}
      <div className="min-w-0 flex-1">
        <p className="font-nunito text-[15px] font-extrabold">{title}</p>
        {text ? <div className="mt-0.5 text-sm font-semibold leading-5 text-owl-ink/80">{text}</div> : null}
      </div>
      {onDismiss ? <button type="button" onClick={onDismiss} aria-label="Dismiss" className={`rounded-full p-1 hover:bg-black/5 ${focusRing}`}><Icon name="x" size={14} /></button> : null}
    </div>
  );
}

/** A full-screen state over the exam (paused, fullscreen needed, taken over…): the timer keeps running behind it. */
export function BlockingScreen({ owl, icon, title, text, children, dark = false }: { owl?: OwlMood; icon?: IconName; title: string; text: ReactNode; children?: ReactNode; dark?: boolean }) {
  return (
    <div className={`fixed inset-0 z-[70] flex items-center justify-center p-6 ${dark ? "bg-owl-navy/95 text-white backdrop-blur" : "bg-owl-page"}`} role="alertdialog" aria-modal="true" aria-label={title}>
      <div className="owl-dialog flex max-w-md flex-col items-center text-center">
        {owl ? <OwlImage mood={owl} width={150} /> : icon ? <span className={`flex h-16 w-16 items-center justify-center rounded-full ${dark ? "bg-white/10 text-owl-gold" : "bg-owl-tile text-owl-navy"}`}><Icon name={icon} size={30} /></span> : null}
        <h2 className={`mt-4 font-fredoka text-2xl font-semibold ${dark ? "text-white" : "text-owl-ink"}`} aria-live="polite">{title}</h2>
        <div className={`mt-2 text-[15px] leading-[22px] ${dark ? "text-white/75" : "text-owl-muted"}`}>{text}</div>
        {children ? <div className="mt-6 flex flex-col items-center gap-3">{children}</div> : null}
      </div>
    </div>
  );
}
