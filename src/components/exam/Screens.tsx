"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { Attempt, TestAccess, TestAnalytics, TestQuestion, TestSummary } from "@/lib/exam-client/api";
import { clock, marksLabel, percentOf, statusAt, useNow, whenLabel } from "@/lib/exam-client/format";
import { MAX_VIOLATIONS } from "@shared/integrity";
import { Chip, Notice, OwlButton } from "./ExamParts";
import { Icon, OwlImage, type IconName } from "./Icon";
import { QuestionView } from "./QuestionView";

// The screens around the questions: the test's intro (rules, and the start
// button), and the review after submitting, in the app's owl look.

const card = "rounded-[22px] border-[1.5px] border-owl-line bg-owl-surface shadow-owl";

export function BackLink() {
  return (
    <Link href="/student" className="inline-flex items-center gap-1 rounded font-nunito text-sm font-extrabold text-owl-slate-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-owl-navy">
      <Icon name="left" size={16} />My tests
    </Link>
  );
}

function Fact({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-owl-surface2 px-3.5 py-3">
      <span className="flex h-9 w-9 items-center justify-center rounded-full bg-owl-surface text-owl-navy"><Icon name={icon} size={18} /></span>
      <div>
        <p className="font-nunito text-xs font-extrabold uppercase tracking-[0.6px] text-owl-muted">{label}</p>
        <p className="font-nunito text-[15px] font-extrabold text-owl-ink">{value}</p>
      </div>
    </div>
  );
}

const RULES: { icon: IconName; text: string }[] = [
  { icon: "maximize", text: "The test runs in fullscreen. Leaving fullscreen is recorded. (Phones and tablets that can't go fullscreen skip this.)" },
  { icon: "split", text: "Stay on this tab. Switching tabs, windows or apps is recorded, and if this tab is hidden or closed for more than 10 seconds the test pauses until your teacher lets you continue." },
  { icon: "copy", text: "Copying, pasting, right-clicking, printing and developer tools are blocked and recorded." },
  { icon: "shield", text: `After ${MAX_VIOLATIONS} recorded violations the test pauses for your teacher's decision.` },
  { icon: "monitor", text: "Open the test in one place only. You can move between the app and this website, but the other one stops." },
  { icon: "cloud", text: "Answers save as you go, even through a short loss of connection. The timer keeps running whatever happens." },
];

/** Before starting (or to carry on): facts, the rules, and the button. */
export function Intro({ test, access, attempt, busy, error, onStart, onRequestAccess }: {
  test: TestSummary;
  access?: TestAccess;
  attempt: Attempt | null;
  busy: boolean;
  error: string | null;
  onStart: () => void;
  onRequestAccess: () => void;
}) {
  const [agreed, setAgreed] = useState(Boolean(attempt));
  const now = useNow(10_000);
  const resuming = attempt?.state === "in-progress" || attempt?.state === "suspended";
  // By the clock now: a test that opens or closes while this screen is up changes at once.
  const status = statusAt(test, now);
  const open = status === "open";
  // Starting late is allowed (the server refuses only for old tests); the time limit is then cut short at closing.
  const minutesUntilClose = test.closesAt ? Math.floor((new Date(test.closesAt).getTime() - now) / 60_000) : null;
  const shortened = !resuming && open && minutesUntilClose !== null && minutesUntilClose < test.durationMinutes;
  const allowed = access?.allowed !== false;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-6 sm:py-10">
      <BackLink />
      <div className={`${card} relative overflow-hidden p-5 sm:p-7`}>
        <OwlImage mood="reading" width={96} className="absolute -right-2 -top-1 opacity-95 sm:right-3 sm:top-2" />
        <p className="font-nunito text-xs font-extrabold uppercase tracking-[0.7px] text-owl-muted">{[test.subject, test.teacher?.name].filter(Boolean).join(" · ") || "Test"}</p>
        <h1 className="mt-1 max-w-[78%] font-fredoka text-[28px] font-semibold leading-8 text-owl-ink">{test.title}</h1>
        <div className="mt-5 grid grid-cols-2 gap-2.5">
          <Fact icon="grid" label="Questions" value={String(test.questionCount)} />
          <Fact icon="timer" label="Time" value={`${test.durationMinutes} min`} />
          <Fact icon="chart" label="Marks" value={`${test.maxScore} total`} />
          <Fact icon="checkCircle" label="Each question" value={marksLabel(test.marksPerQuestion, test.negativeMarks)} />
        </div>
        <p className="mt-4 text-sm font-semibold text-owl-muted">
          {status === "scheduled" ? `Opens ${whenLabel(test.opensAt, now)}.` : !test.closesAt ? "No closing time." : `${status === "closed" ? "Closed" : "Closes"} ${whenLabel(test.closesAt, now)}.`}
        </p>
      </div>

      <div className={`${card} p-5 sm:p-7`}>
        <h2 className="font-fredoka text-xl font-semibold text-owl-ink">Before you start</h2>
        <ul className="mt-3 flex flex-col gap-3">
          {RULES.map((r) => (
            <li key={r.text} className="flex gap-3 text-[15px] leading-[22px] text-owl-ink">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-owl-gold-soft text-owl-gold-text"><Icon name={r.icon} size={15} /></span>
              {r.text}
            </li>
          ))}
        </ul>
        <p className="mt-4 rounded-2xl bg-owl-slate-soft px-4 py-3 text-sm font-semibold text-owl-slate-ink">
          Keys: A–D or 1–4 pick an answer (again to clear), ← and → move, M marks for review. Marks for review stay on this device only.
        </p>
      </div>

      {error ? <Notice tone="danger" icon="alert" title={error} live /> : null}
      {shortened ? (
        <Notice
          tone="warning"
          icon="timer"
          title={minutesUntilClose! > 0 ? `You'll have about ${minutesUntilClose} min` : "This test is about to close"}
          text={`The test closes before the full ${test.durationMinutes} minutes, so your time ends when it closes.`}
          live
        />
      ) : null}

      {!allowed ? (
        <Notice
          tone="info"
          icon="lock"
          title={access?.request === "pending" ? "Access requested" : access?.request === "declined" ? "Your request was declined" : "This test needs your teacher's permission"}
          text={access?.request === "pending" ? "Your teacher will see your request. Check back here later." : undefined}
        />
      ) : null}

      <div className={`${card} flex flex-col gap-4 p-5 sm:p-6`}>
        {!resuming && allowed ? (
          <label className="flex cursor-pointer items-start gap-3 text-[15px] font-semibold leading-[22px] text-owl-ink">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 h-5 w-5 accent-owl-navy" />
            I&apos;ve read the rules. I&apos;ll stay on this tab until I submit.
          </label>
        ) : null}
        {!allowed ? (
          access?.canRequest ? <OwlButton label="Ask for access" icon="send" onClick={onRequestAccess} loading={busy} /> : null
        ) : !open ? (
          <OwlButton label={status === "scheduled" ? `Opens ${whenLabel(test.opensAt, now)}` : "This test has closed"} disabled />
        ) : (
          <OwlButton
            label={attempt?.state === "suspended" ? "Open the paused test" : resuming ? "Continue the test" : "Start the test"}
            icon="play"
            tone="primary"
            onClick={onStart}
            loading={busy}
            disabled={!agreed && !resuming}
            className="w-full sm:w-auto sm:self-end"
          />
        )}
        {resuming ? <p className="text-sm font-semibold text-owl-muted">Your answers and time are kept. If the test is open in the app or another tab, that one stops.</p> : null}
      </div>
    </div>
  );
}

type Filter = "all" | "incorrect" | "unanswered";

/** After submitting: a confirmation until the test closes, then the score, topics and every question with its solution. */
export function Review({ test, attempt, questions, analytics }: { test: TestSummary; attempt: Attempt; questions: TestQuestion[]; analytics?: TestAnalytics | null }) {
  const result = attempt.result;
  const released = result?.score !== undefined;
  const [filter, setFilter] = useState<Filter>("all");
  const byIndex = useMemo(() => new Map(attempt.answers.map((a) => [a.index, a])), [attempt.answers]);

  if (!released) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center gap-4 px-4 py-10 text-center">
        <OwlImage mood={attempt.endedReason === "violation" ? "sad" : "cheer"} width={170} />
        <h1 className="font-fredoka text-[28px] font-semibold text-owl-ink">{attempt.endedReason === "violation" ? "Your test was ended" : "Submitted!"}</h1>
        <p className="text-[15px] leading-[22px] text-owl-muted">
          {attempt.endedReason === "violation"
            ? "Your teacher ended the test after it was paused. Your saved answers were submitted."
            : `Your answers for “${test.title}” are in.`}{" "}
          Scores and solutions appear here when the test closes{test.closesAt ? ` ${whenLabel(test.closesAt)}` : ""}.
        </p>
        <div className={`${card} w-full p-4 text-left`}>
          <p className="flex items-center gap-2 text-sm font-semibold text-owl-ink"><Icon name="checkCircle" size={18} className="text-owl-green-ink" />Submitted {result?.submittedAt ? whenLabel(result.submittedAt) : ""}</p>
          <p className="mt-1 text-sm font-semibold text-owl-muted">{attempt.answers.filter((a) => a.selected !== null).length} of {questions.length || test.questionCount} answered</p>
        </div>
        <Link href="/student" className="font-nunito text-sm font-extrabold text-owl-slate-ink hover:underline">Back to my tests</Link>
      </div>
    );
  }

  const score = result?.score ?? 0;
  const max = result?.maxScore ?? test.maxScore;
  const pct = percentOf(score, max);
  const stateOf = (index: number): Filter | "correct" => {
    const a = byIndex.get(index);
    if (!a || a.selected === null) return "unanswered";
    return a.correct ? "correct" : "incorrect";
  };
  const shown = questions.filter((q) => filter === "all" || stateOf(q.index) === filter);
  const topics = (analytics?.topics ?? []).filter((t) => t.classified);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:py-10">
      <BackLink />
      <div className={`${card} flex flex-col items-center gap-4 p-6 text-center sm:flex-row sm:text-left`}>
        <OwlImage mood={pct >= 40 ? "cheer" : "reading"} width={120} />
        <div className="flex-1">
          <p className="font-nunito text-xs font-extrabold uppercase tracking-[0.7px] text-owl-muted">{test.title}</p>
          <p className="mt-1 font-fredoka text-[44px] font-semibold leading-none text-owl-ink tabular-nums">{score}<span className="text-2xl text-owl-muted"> / {max}</span></p>
          <p className="mt-2 font-nunito text-sm font-bold text-owl-muted">
            {pct}%{analytics ? ` · Rank ${analytics.rank} of ${analytics.ranked}` : ""}{result?.timeTakenSeconds ? ` · ${clock(result.timeTakenSeconds)} taken` : ""}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2.5">
        {[
          { label: "Correct", value: result?.correct ?? 0, tone: "bg-owl-green-soft text-owl-green-ink" },
          { label: "Incorrect", value: result?.wrong ?? 0, tone: "bg-owl-orange-soft text-owl-orange-ink" },
          { label: "Unanswered", value: result?.skipped ?? 0, tone: "bg-owl-slate-soft text-owl-slate-ink" },
        ].map((s) => (
          <div key={s.label} className={`rounded-[18px] px-3 py-4 text-center ${s.tone}`}>
            <p className="font-fredoka text-3xl font-semibold tabular-nums">{s.value}</p>
            <p className="font-nunito text-xs font-extrabold">{s.label}</p>
          </div>
        ))}
      </div>

      {topics.length ? (
        <div className={`${card} p-5`}>
          <h2 className="font-fredoka text-xl font-semibold text-owl-ink">Topics</h2>
          <ul className="mt-3 flex flex-col gap-3">
            {topics.map((t) => {
              const share = t.questions ? Math.round((t.correct / t.questions) * 100) : 0;
              return (
                <li key={`${t.subject}-${t.label}`}>
                  <div className="flex items-baseline justify-between gap-3 text-sm font-bold text-owl-ink">
                    <span className="truncate">{t.label}</span>
                    <span className="shrink-0 tabular-nums text-owl-muted">{t.correct}/{t.questions} right</span>
                  </div>
                  <div className="mt-1.5 h-2 rounded-full bg-owl-track"><div className={`h-full rounded-full ${share >= 60 ? "bg-owl-green" : share >= 30 ? "bg-owl-gold" : "bg-owl-orange"}`} style={{ width: `${share}%` }} /></div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-3 pt-2">
        <h2 className="font-fredoka text-xl font-semibold text-owl-ink">Questions</h2>
        <div role="tablist" aria-label="Show" className="flex gap-1.5">
          {(["all", "incorrect", "unanswered"] as Filter[]).map((f) => (
            <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={`rounded-full px-3 py-1.5 font-nunito text-xs font-extrabold capitalize ${filter === f ? "bg-owl-navy text-white" : "border-[1.5px] border-owl-line bg-owl-surface text-owl-ink hover:bg-owl-surface2"}`}>
              {f}
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? <p className="py-6 text-center text-sm font-semibold text-owl-muted">No questions here.</p> : null}
      {shown.map((q) => {
        const a = byIndex.get(q.index);
        const state = stateOf(q.index);
        return (
          <section key={q.index} aria-label={`Question ${q.index + 1}`}>
            <QuestionView
              question={q}
              selected={a?.selected ?? null}
              reveal
              answerCorrect={a?.correct ?? null}
              cardTop={
                <div className="flex flex-wrap items-center gap-1.5">
                  <Chip label={`Question ${q.index + 1}`} tone="slate" />
                  <Chip label={state === "correct" ? "Correct" : state === "incorrect" ? "Incorrect" : "Unanswered"} tone={state === "correct" ? "green" : state === "incorrect" ? "orange" : "gold"} />
                  {q.chapter ? <span className="truncate text-xs font-semibold text-owl-muted">{q.chapter}</span> : null}
                </div>
              }
            />
          </section>
        );
      })}
    </div>
  );
}
