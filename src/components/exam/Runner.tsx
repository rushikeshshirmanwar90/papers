"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { INTEGRITY_EVENTS, type IntegrityEvent } from "@shared/integrity";
import { createAnswerSaver, type AnswerSaver, type SaveState } from "@/lib/exam-client/answer-saver";
import { mergeSavedAnswers, restorableAnswers, type SavedAnswer } from "@/lib/exam-client/answer-sync";
import { ApiError, examApi, errorText, usingLiveServer, type Attempt, type StudentUser, type TestQuestion, type TestSummary } from "@/lib/exam-client/api";
import { clearDraft, loadDraft, saveDraft, tabId } from "@/lib/exam-client/draft";
import { cellStatus, clock, examCounts, marksLabel, optionSlots, secondsLeft, skewOf, spokenDuration, type CellStatus } from "@/lib/exam-client/format";
import { answeredIn, buildSections, landingFor, sectionOf, stepFrom, walkOrder } from "@/lib/exam-client/sections";
import { useExamVisibility } from "@/lib/exam-client/use-exam-visibility";
import { exitFullscreen, useProctoring } from "@/lib/exam-client/use-proctoring";
import {
  BlockingScreen,
  CountTile,
  Notice,
  OwlButton,
  OwlDialog,
  PaletteGrid,
  PaletteSheet,
  QuestionChips,
  QuestionPage,
  QuestionPageTurn,
  QuestionTools,
  QuestionTopBar,
  useQuestionTurn,
  type PaletteGroup,
  type SaveLineState,
} from "./ExamParts";
import { Icon } from "./Icon";
import { QuestionView } from "./QuestionView";

/**
 * Answering a test on the web: the app's runner (pcmb-paper test-runner.tsx,
 * owl look) with mgm-test's browser proctoring. The server owns the clock,
 * the answers and every rule; this page only reports and shows.
 */
export function Runner({ test, attempt: initialAttempt, questions, user, onSubmitted, onExit }: {
  test: TestSummary;
  attempt: Attempt;
  questions: TestQuestion[];
  user: StudentUser;
  onSubmitted: (attempt: Attempt, questions: TestQuestion[]) => void;
  /** Leaves without submitting: only offered once time is up and the server has the saved answers. */
  onExit: () => void;
}) {
  const [attempt, setAttempt] = useState(initialAttempt);
  const liveAttempt = useRef(initialAttempt);
  const suspended = attempt.state === "suspended";
  const [answers, setAnswers] = useState<Map<number, string | null>>(() => new Map(initialAttempt.answers.map((a) => [a.index, a.selected])));
  const answersRef = useRef(answers);
  const savedAnswers = useRef(new Map<number, SavedAnswer>(initialAttempt.answers.map((a) => [a.index, a])));
  // Questions marked for review: a study aid kept in this browser, never sent (as in the app).
  const [marked, setMarked] = useState<Set<number>>(() => new Set());
  const markedRef = useRef(marked);
  const touched = useRef(new Set<number>());
  const [restored, setRestored] = useState(false);
  const [current, setCurrent] = useState(0);
  const positionRef = useRef(0);
  const visitedRef = useRef(new Set<number>(questions.length ? [questions[0].index] : []));
  const [visited, setVisited] = useState<Set<number>>(() => new Set(visitedRef.current));
  const skewRef = useRef(skewOf(initialAttempt.serverTime));
  const [remaining, setRemaining] = useState(() => (initialAttempt.state === "suspended" ? Math.floor((initialAttempt.remainingMs ?? 0) / 1000) : secondsLeft(initialAttempt.deadline, skewOf(initialAttempt.serverTime))));
  const [showPalette, setShowPalette] = useState(false);
  const [asking, setAsking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [online, setOnline] = useState(true);
  const [warning, setWarning] = useState<{ minutes: number } | null>(null);
  const [taken, setTaken] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [popLetter, setPopLetter] = useState<string | null>(null);
  const submittedRef = useRef(false);
  const mainRef = useRef<HTMLDivElement>(null);
  const sections = useMemo(() => buildSections(questions), [questions]);
  const order = useMemo(() => walkOrder(sections), [sections]);
  const lastInSection = useRef(new Map<string, number>());
  const qt = useQuestionTurn();
  const tab = useMemo(() => tabId(test.id), [test.id]);

  // ── Status from the server ────────────────────────────────────────────────
  const saverRef = useRef<AnswerSaver | null>(null);
  const persistDraftNow = useCallback(() => {
    saveDraft(user.id, test.id, { startedAt: initialAttempt.startedAt, marks: [...markedRef.current], pending: saverRef.current?.unconfirmed() ?? [], current: positionRef.current, visited: [...visitedRef.current] });
  }, [user.id, test.id, initialAttempt.startedAt]);

  const applyStatus = useCallback((value: Attempt, reviewQuestions?: TestQuestion[], mergeDuringSave = false) => {
    const previous = liveAttempt.current;
    // Responses from another attempt or an older control generation are ignored (attempt-status.ts in the app).
    if (previous.startedAt !== value.startedAt || (previous.state === "submitted" && value.state !== "submitted")) return;
    if ((value.revision ?? 0) < (previous.revision ?? 0) || (value.resumeVersion ?? 0) < (previous.resumeVersion ?? 0)) return;
    if (mergeDuringSave || !saverRef.current?.saving || value.state === "submitted") {
      const saved = value.answers.filter((a) => (a.version ?? 0) >= (savedAnswers.current.get(a.index)?.version ?? 0));
      const next = mergeSavedAnswers(answersRef.current, saverRef.current?.unconfirmed() ?? [], saved);
      answersRef.current = next;
      setAnswers(next);
      for (const answer of saved) savedAnswers.current.set(answer.index, answer);
    }
    liveAttempt.current = value;
    skewRef.current = skewOf(value.serverTime);
    setAttempt(value);
    if (value.state === "submitted") {
      submittedRef.current = true;
      saverRef.current?.pause();
      onSubmitted(value, reviewQuestions ?? questions);
    } else if (value.state === "suspended") {
      saverRef.current?.pause();
      setRemaining(Math.floor((value.remainingMs ?? 0) / 1000));
      persistDraftNow();
    } else {
      setRemaining(secondsLeft(value.deadline, skewRef.current));
    }
  }, [onSubmitted, persistDraftNow, questions]);
  const applyStatusRef = useRef(applyStatus);
  useEffect(() => {
    applyStatusRef.current = applyStatus;
  }, [applyStatus]);

  const statusRequest = useRef<Promise<Attempt | null> | null>(null);
  const refreshStatus = useCallback(() => {
    if (statusRequest.current) return statusRequest.current;
    statusRequest.current = examApi
      .status(test.id)
      .then(({ attempt: a, questions: q }) => {
        if (a) applyStatusRef.current(a, q);
        return a;
      })
      .catch(() => null)
      .finally(() => {
        statusRequest.current = null;
      });
    return statusRequest.current;
  }, [test.id]);

  // ── Autosave ──────────────────────────────────────────────────────────────
  useEffect(() => {
    const saver = createAnswerSaver({
      save: async (changed) => {
        try {
          const result = await examApi.saveAnswers(test.id, changed, liveAttempt.current.resumeVersion ?? 0);
          for (const answer of result.answers) {
            if ((answer.version ?? 0) >= (savedAnswers.current.get(answer.index)?.version ?? 0)) savedAnswers.current.set(answer.index, answer);
          }
        } catch (e) {
          if (e instanceof ApiError && e.code === "session_taken") setTaken(true);
          else if (e instanceof ApiError && e.status === 409) {
            const status = await examApi.status(test.id).catch(() => null);
            if (status?.attempt) applyStatusRef.current(status.attempt, status.questions, true);
          }
          throw e;
        }
      },
      read: (index) => answersRef.current.get(index) ?? null,
      readVersion: (index) => savedAnswers.current.get(index)?.version ?? 0,
      onState: setSaveState,
    });
    saverRef.current = saver;
    saver.pause();
    return () => {
      const unconfirmed = saver.unconfirmed();
      saver.dispose();
      saverRef.current = null;
      if (!submittedRef.current) saveDraft(user.id, test.id, { startedAt: initialAttempt.startedAt, marks: [...markedRef.current], pending: unconfirmed, current: positionRef.current, visited: [...visitedRef.current] });
    };
  }, [test.id, user.id, initialAttempt.startedAt]);

  // Coming back: review marks, place, and answers the server never confirmed.
  useEffect(() => {
    const draft = loadDraft(user.id, test.id, initialAttempt.startedAt);
    if (draft) {
      if (draft.current !== undefined && draft.current < questions.length) {
        positionRef.current = draft.current;
        setCurrent(draft.current);
      }
      if (draft.visited) {
        visitedRef.current = new Set(draft.visited);
        setVisited(new Set(visitedRef.current));
      }
      const known = new Set(questions.map((q) => q.index));
      const marks = new Set(draft.marks.filter((i) => known.has(i)));
      markedRef.current = marks;
      setMarked(marks);
      const pending = restorableAnswers(draft.pending, [...savedAnswers.current.values()]).filter((p) => known.has(p.index) && !touched.current.has(p.index));
      if (pending.length) {
        const next = new Map(answersRef.current);
        pending.forEach((p) => next.set(p.index, p.selected));
        answersRef.current = next;
        setAnswers(next);
        pending.forEach((p) => saverRef.current?.change(p.index));
      }
    }
    setRestored(true);
  }, [user.id, test.id, initialAttempt.startedAt, questions]);

  useEffect(() => {
    if (!restored) return;
    const timer = window.setTimeout(() => {
      if (!submittedRef.current) persistDraftNow();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [marked, answers, saveState, current, restored, persistDraftNow]);

  // Closing the tab: what isn't confirmed yet goes with keepalive (it survives the page), and stays in the draft.
  useEffect(() => {
    const onLeave = () => {
      if (submittedRef.current) return;
      const unsent = saverRef.current?.unsent() ?? [];
      persistDraftNow();
      if (unsent.length) void examApi.saveAnswers(test.id, unsent, liveAttempt.current.resumeVersion ?? 0).catch(() => {});
    };
    window.addEventListener("pagehide", onLeave);
    return () => window.removeEventListener("pagehide", onLeave);
  }, [test.id, persistDraftNow]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  // ── Visibility (the app's protocol) and proctoring ───────────────────────
  const { blocked: visibilityBlocked, visible: isExamVisible, canAnswer: canAnswerExam, heardRecently } = useExamVisibility({
    userId: user.id, testId: test.id, attempt, skew: skewRef, generation,
    onStatus: applyStatus, onLoss: persistDraftNow, onTaken: () => setTaken(true),
  });
  useEffect(() => {
    // Heartbeat answers carry the attempt's state; this poll runs only when they don't (paused, ended, time up).
    const interval = window.setInterval(() => {
      if (isExamVisible() && !heardRecently()) void refreshStatus();
    }, 5000);
    return () => window.clearInterval(interval);
  }, [refreshStatus, isExamVisible, heardRecently]);

  // Through the live server (development) the events aren't recorded there yet: the page counts its own warnings.
  const localWarnings = useRef({ resumeVersion: 0, count: 0 });
  const report = useCallback(async (type: IntegrityEvent, detail?: string) => {
    if (submittedRef.current) return null;
    if (usingLiveServer()) {
      const version = liveAttempt.current.resumeVersion ?? 0;
      if (localWarnings.current.resumeVersion !== version) localWarnings.current = { resumeVersion: version, count: 0 };
      if (INTEGRITY_EVENTS[type].violation) localWarnings.current.count++;
      return { violations: localWarnings.current.count, maxViolations: 0 };
    }
    try {
      const result = await examApi.event(test.id, { type, detail, tab, resumeVersion: liveAttempt.current.resumeVersion ?? 0 });
      applyStatusRef.current(result.attempt, result.questions);
      return result.attempt.integrity ? { violations: result.attempt.integrity.violations, maxViolations: result.attempt.integrity.maxViolations } : null;
    } catch (e) {
      if (e instanceof ApiError && e.code === "session_taken") setTaken(true);
      return null;
    }
  }, [test.id, tab]);
  const running = attempt.state === "in-progress" && !taken;
  const proctoring = useProctoring({ enabled: running, report });

  const holdSaving = !restored || suspended || visibilityBlocked || taken || remaining === 0;
  useEffect(() => {
    if (holdSaving) saverRef.current?.pause();
    else saverRef.current?.resume();
  }, [holdSaving]);

  // "Checking examination status" only when the wait is more than a blink (coming back to the window).
  const [showChecking, setShowChecking] = useState(false);
  useEffect(() => {
    if (!visibilityBlocked) {
      setShowChecking(false);
      return;
    }
    const timer = window.setTimeout(() => setShowChecking(true), 1200);
    return () => window.clearTimeout(timer);
  }, [visibilityBlocked]);

  // ── The clock: warnings at 5 and 1 minutes; at zero, the server decides ────
  const warned = useRef({ five: false, one: false });
  const lastExpiryTry = useRef(0);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (liveAttempt.current.state === "suspended") return;
      const left = secondsLeft(liveAttempt.current.deadline, skewRef.current);
      setRemaining(left);
      if (left === 0) {
        // The teacher may have added time: the server re-reads the deadline and ends the attempt only if it's really up.
        if (Date.now() - lastExpiryTry.current >= 5000) {
          lastExpiryTry.current = Date.now();
          void refreshStatus();
        }
      } else if (left <= 60 && !warned.current.one) {
        warned.current.one = warned.current.five = true;
        setWarning({ minutes: 1 });
      } else if (left <= 300 && !warned.current.five) {
        warned.current.five = true;
        setWarning({ minutes: Math.max(1, Math.ceil(left / 60)) });
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [refreshStatus]);
  useEffect(() => {
    if (!warning) return;
    const timer = window.setTimeout(() => setWarning(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [warning]);

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [current]);

  // ── Answering ─────────────────────────────────────────────────────────────
  const blockedNow = taken || proctoring.fullscreenNeeded || suspended || visibilityBlocked;
  const select = (value: string | null) => {
    if (!restored || liveAttempt.current.state !== "in-progress" || taken || !canAnswerExam() || remaining === 0 || submitting || qt.turning.current) return;
    const index = questions[current].index;
    answersRef.current = new Map(answersRef.current).set(index, value);
    setAnswers(answersRef.current);
    setPopLetter(questions[current].answerType === "Numerical" ? null : value);
    touched.current.add(index);
    saverRef.current?.change(index);
    persistDraftNow();
  };

  const numberAt = (position: number) => order.indexOf(position) + 1;
  const marksText = marksLabel(test.marksPerQuestion, test.negativeMarks);
  const chipsAt = (position: number) => (
    <QuestionChips number={numberAt(position)} total={questions.length} marks={marksText} marked={markedRef.current.has(questions[position].index)} topic={questions[position].chapter || undefined} />
  );
  const pageCopy = (position: number) => {
    const q = questions[position];
    return (
      <QuestionPage owl="slot">
        <QuestionView question={q} selected={answersRef.current.get(q.index) ?? null} cardTop={chipsAt(position)} />
      </QuestionPage>
    );
  };

  const goTo = (position: number) => {
    if (qt.turning.current) return;
    const target = Math.min(questions.length - 1, Math.max(0, position));
    const from = positionRef.current;
    if (target !== from) qt.begin(order.indexOf(target) >= order.indexOf(from) ? 1 : -1, pageCopy(from), pageCopy(target));
    positionRef.current = target;
    setCurrent(target);
    setPopLetter(null);
    const owner = sectionOf(sections, target);
    if (owner) lastInSection.current.set(owner.key, target);
    visitedRef.current.add(questions[target].index);
    setVisited(new Set(visitedRef.current));
    persistDraftNow();
  };

  const toggleMark = () => {
    const index = questions[current].index;
    const next = new Set(markedRef.current);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    markedRef.current = next;
    setMarked(next);
    persistDraftNow();
  };

  const submit = useCallback(async () => {
    if (submittedRef.current || liveAttempt.current.state !== "in-progress" || !canAnswerExam()) return;
    submittedRef.current = true;
    saverRef.current?.pause();
    setSubmitting(true);
    setError(null);
    try {
      await saverRef.current?.flush();
      const all = questions.map((q) => ({ index: q.index, selected: answersRef.current.get(q.index) ?? null, baseVersion: savedAnswers.current.get(q.index)?.version ?? 0 }));
      const result = await examApi.submit(test.id, all, liveAttempt.current.resumeVersion ?? 0);
      if (result.attempt.state !== "submitted") {
        submittedRef.current = false;
        applyStatusRef.current(result.attempt);
      } else {
        clearDraft(user.id, test.id);
        exitFullscreen();
        onSubmitted(result.attempt, result.questions);
      }
    } catch (e) {
      submittedRef.current = false;
      if (e instanceof ApiError && e.code === "session_taken") setTaken(true);
      else if (e instanceof ApiError && e.status === 409) await refreshStatus();
      setError(`${errorText(e, "Couldn't submit.")} Check your connection and try again.`);
      if (liveAttempt.current.state === "in-progress") saverRef.current?.resume();
    } finally {
      setSubmitting(false);
    }
  }, [canAnswerExam, questions, test.id, user.id, onSubmitted, refreshStatus]);

  const q = questions[current];
  const section = sectionOf(sections, current) ?? sections[0];
  const prevPosition = stepFrom(order, current, -1);
  const nextPosition = stepFrom(order, current, 1);
  const last = nextPosition === null;
  const isAnswered = (index: number) => (answers.get(index) ?? null) !== null;
  const statusOf = (index: number): CellStatus => cellStatus(isAnswered(index), marked.has(index), visited.has(index));
  const answeredAt = (position: number) => isAnswered(questions[position].index);
  const counts = examCounts(questions.map((x) => statusOf(x.index)));
  const timeUp = remaining === 0;
  const askSubmit = () => {
    if (suspended || visibilityBlocked || timeUp || taken) return;
    setShowPalette(false);
    setAsking(true);
  };

  // Keyboard: A–D or 1–4 to answer, ← → to move, M to mark for review (not while a dialog or block is up).
  const keysOn = !asking && !showPalette && !blockedNow && !proctoring.violation;
  const keyActions = useRef({ select, goTo, toggleMark, prevPosition, nextPosition, q, answers });
  keyActions.current = { select, goTo, toggleMark, prevPosition, nextPosition, q, answers };
  useEffect(() => {
    if (!keysOn) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const a = keyActions.current;
      const key = event.key.toLowerCase();
      const choice = Math.max("abcd".indexOf(key), "1234".indexOf(key));
      if (choice >= 0 && a.q.answerType !== "Numerical") {
        const letter = "ABCD"[choice];
        if (choice >= optionSlots(a.q).length) return; // True/False shows only A and B
        a.select((a.answers.get(a.q.index) ?? null) === letter ? null : letter);
      } else if (event.key === "ArrowRight" && a.nextPosition !== null) a.goTo(a.nextPosition);
      else if (event.key === "ArrowLeft" && a.prevPosition !== null) a.goTo(a.prevPosition);
      else if (key === "m") a.toggleMark();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keysOn]);

  const saveLine: SaveLineState = saveState === "error" ? (online ? "error" : "offline") : saveState === "saved" ? "saved" : "saving";
  const groups: PaletteGroup[] = sections.map((s) => ({
    title: sections.length > 1 ? `${s.label} · ${answeredIn(s, answeredAt)}/${s.positions.length}` : undefined,
    cells: s.positions.map((i) => {
      const st = statusOf(questions[i].index);
      const done = st === "answered" || st === "answered-marked";
      const isMarked = st === "marked" || st === "answered-marked";
      const unseen = st === "not-visited";
      return {
        key: questions[i].index,
        number: numberAt(i),
        state: done ? ("answered" as const) : unseen ? ("unvisited" as const) : ("unanswered" as const),
        marked: isMarked,
        current: i === current,
        label: `${sections.length > 1 ? `${s.label} ` : ""}question ${numberAt(i)}, ${[done ? "answered" : unseen ? "not visited" : "not answered", isMarked ? "marked for review" : null, i === current ? "current" : null].filter(Boolean).join(", ")}`,
        onPress: () => {
          goTo(i);
          setShowPalette(false);
        },
      };
    }),
  }));
  const watermark = `${user.email} · ${test.title}`;
  const violation = proctoring.violation;

  return (
    <div className="owl-no-select flex h-dvh flex-col overflow-hidden bg-owl-page">
      <QuestionTopBar
        overline={sections.length > 1 ? section.label : test.subject || "Test"}
        title={test.title}
        timer={{ text: clock(remaining), label: `Time left, ${spokenDuration(remaining)}`, urgent: remaining <= 60 }}
        saved={saveLine}
        onRetrySave={() => saverRef.current?.retryNow()}
        answered={{ count: counts.answered, total: questions.length }}
        onOpenPalette={() => setShowPalette(true)}
        sections={sections.map((s) => ({
          key: s.key,
          label: s.label,
          done: answeredIn(s, answeredAt),
          total: s.positions.length,
          active: s.key === section.key,
          onPress: () => {
            lastInSection.current.set(section.key, current);
            goTo(landingFor(s, lastInSection.current));
          },
        }))}
        progress={counts.answered / Math.max(1, questions.length)}
        trailing={<OwlButton label="Submit" icon="send" onClick={askSubmit} disabled={submitting || timeUp} className="hidden min-h-[40px] px-4 text-sm sm:inline-flex" />}
      />

      <div className="relative flex min-h-0 flex-1">
        <aside className="hidden w-[300px] shrink-0 overflow-y-auto border-r-[1.5px] border-owl-line bg-owl-surface p-5 lg:block" aria-label="All questions">
          <h2 className="mb-3 font-fredoka text-lg font-semibold text-owl-ink">All questions</h2>
          <PaletteGrid groups={groups} counts={counts} />
          <p className="mt-5 text-xs leading-5 text-owl-muted">
            Keys: <Kbd>A</Kbd>–<Kbd>D</Kbd> answer · <Kbd>←</Kbd> <Kbd>→</Kbd> move · <Kbd>M</Kbd> mark
          </p>
        </aside>

        <main ref={mainRef} className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 pb-8 pt-4 sm:px-6">
            {warning ? (
              <Notice
                tone={warning.minutes <= 1 ? "danger" : "warning"}
                icon="timer"
                title={`${warning.minutes} minute${warning.minutes === 1 ? "" : "s"} left`}
                text="Your answers save as you go. The test submits itself when time runs out."
                onDismiss={() => setWarning(null)}
                live
              />
            ) : null}
            {timeUp && !suspended ? <Notice icon="sync" title="Checking examination status" text="Waiting for the server to confirm your deadline. Your answers are kept." live /> : null}
            {!online ? <Notice tone="warning" icon="wifi" title="You're offline" text="Keep answering: your answers are kept on this computer and saved when the connection is back. The timer keeps running." live /> : null}

            <QuestionPageTurn state={qt}>
              <QuestionPage tools={<QuestionTools marked={marked.has(q.index)} onToggleMark={toggleMark} onClear={isAnswered(q.index) ? () => select(null) : null} />}>
                <QuestionView question={q} selected={answers.get(q.index) ?? null} onSelect={(v) => select(v)} cardTop={chipsAt(current)} popLetter={popLetter} />
              </QuestionPage>
            </QuestionPageTurn>
          </div>
        </main>

        {/* A faint watermark with the student's identity discourages photographing and sharing the paper. */}
        <div aria-hidden className="pointer-events-none absolute inset-0 z-10 overflow-hidden opacity-[0.05]">
          <div className="absolute -inset-1/2 flex rotate-[-24deg] flex-wrap content-start gap-x-24 gap-y-20">
            {Array.from({ length: 80 }, (_, i) => (
              <span key={i} className="whitespace-nowrap font-nunito text-sm font-bold text-owl-ink">{watermark}</span>
            ))}
          </div>
        </div>
      </div>

      <footer className="shrink-0 border-t-[1.5px] border-owl-line bg-owl-surface">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 py-3 sm:px-6">
          {error ? <p role="alert" className="text-sm font-semibold text-owl-orange-ink">{error}</p> : null}
          <div className="flex items-center gap-2">
            <OwlButton label="Previous" icon="left" tone="ghost" onClick={() => prevPosition !== null && goTo(prevPosition)} disabled={prevPosition === null} />
            <div className="flex-1" />
            {!last ? <button type="button" onClick={askSubmit} disabled={submitting || timeUp} className="px-3 font-nunito text-sm font-extrabold text-owl-slate-ink hover:underline disabled:opacity-50 sm:hidden">Submit</button> : null}
            {last ? (
              <OwlButton label="Submit test" icon="send" onClick={askSubmit} loading={submitting} disabled={timeUp} />
            ) : (
              <OwlButton label="Next" onClick={() => nextPosition !== null && goTo(nextPosition)} className="min-w-[120px]" />
            )}
          </div>
          {timeUp && error ? <button type="button" onClick={onExit} className="self-center font-nunito text-sm font-extrabold text-owl-slate-ink hover:underline">Time is up — leave (saved answers are submitted)</button> : null}
        </div>
      </footer>

      {showPalette ? (
        <PaletteSheet onClose={() => setShowPalette(false)} footer={<OwlButton label="Submit test" icon="send" onClick={askSubmit} disabled={submitting || timeUp} className="w-full" />}>
          <PaletteGrid groups={groups} counts={counts} />
        </PaletteSheet>
      ) : null}

      {asking ? (
        <OwlDialog
          owl="confused"
          title="Ready to submit?"
          onClose={() => setAsking(false)}
          actions={
            <>
              <OwlButton label="Continue exam" tone="ghost" onClick={() => setAsking(false)} />
              <OwlButton label="Submit test" icon="send" loading={submitting} onClick={() => { setAsking(false); void submit(); }} />
            </>
          }
        >
          <p className="text-owl-muted">You can&apos;t change answers after this. Unanswered questions score 0.</p>
          <div className="mt-4 grid grid-cols-3 gap-2">
            <CountTile label="Answered" value={counts.answered} tone="green" />
            <CountTile label="Unanswered" value={counts.unanswered} tone="slate" />
            <CountTile label="Marked" value={counts.marked} tone="orange" />
          </div>
          {sections.length > 1 ? <p className="mt-3 text-sm font-semibold text-owl-muted">{sections.map((s) => `${s.label}: ${answeredIn(s, answeredAt)}/${s.positions.length}`).join(" · ")}</p> : null}
          {counts.unanswered > 0 ? (
            <div className="mt-4">
              <p className="text-[13px] font-semibold text-owl-muted">Unanswered — click to go back:</p>
              <div className="mt-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                {order.filter((p) => !answeredAt(p)).map((p) => (
                  <button key={p} type="button" onClick={() => { setAsking(false); goTo(p); }} className="flex h-8 min-w-8 items-center justify-center rounded-lg border-[1.5px] border-owl-line px-2 font-nunito text-xs font-extrabold hover:border-owl-navy">
                    {numberAt(p)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <p className="mt-4 flex items-center gap-1.5 text-[13px] font-semibold text-owl-muted"><Icon name="clock" size={15} />{clock(remaining)} left</p>
        </OwlDialog>
      ) : null}

      {violation && !blockedNow ? (
        <OwlDialog
          title="Warning: exam rule broken"
          label="Proctoring warning"
          actions={<OwlButton label="I understand, return to the test" onClick={proctoring.dismissViolation} />}
        >
          <div className="flex gap-3">
            <Icon name="shield" size={22} className="mt-0.5 text-owl-orange-ink" />
            <div>
              <p className="font-extrabold">{INTEGRITY_EVENTS[violation.type].label}</p>
              {violation.maxViolations > 0 ? (
                <>
                  <p className="text-owl-muted">{INTEGRITY_EVENTS[violation.type].help} This has been recorded and your teacher can see it.</p>
                  <p className={`mt-3 rounded-xl px-3 py-2 text-sm font-extrabold ${violation.maxViolations - violation.violations <= 1 ? "bg-owl-orange-soft text-owl-orange-ink" : "bg-owl-gold-soft text-owl-gold-text"}`}>
                    Violations: {violation.violations} of {violation.maxViolations}. At {violation.maxViolations} your test is paused until your teacher decides.
                  </p>
                </>
              ) : (
                <>
                  <p className="text-owl-muted">{INTEGRITY_EVENTS[violation.type].help} Stay on this tab until you submit.</p>
                  <p className="mt-3 rounded-xl bg-owl-gold-soft px-3 py-2 text-sm font-extrabold text-owl-gold-text">
                    Warning {violation.violations}. Leaving this tab for more than 10 seconds pauses the test for your teacher.
                  </p>
                </>
              )}
            </div>
          </div>
        </OwlDialog>
      ) : null}

      {proctoring.escapeNotice && !blockedNow ? (
        <div role="status" className="owl-toast fixed left-1/2 top-24 z-[65] flex max-w-[92vw] items-center gap-2 rounded-full bg-owl-navy px-4 py-2.5 text-sm font-bold text-white shadow-xl">
          <Icon name="lock" size={16} />Escape is turned off during the test. Holding it leaves fullscreen, which is recorded.
        </div>
      ) : null}

      {/* Screens over everything, most important first. The timer keeps running behind each. */}
      {taken ? (
        <BlockingScreen dark icon="monitor" title="This test is open somewhere else" text="It was opened in another tab, window or device, so this one was paused. This has been recorded and your teacher can see it. Your timer is still running.">
          <OwlButton label="Continue here" tone="gold" onClick={() => { setTaken(false); setGeneration((n) => n + 1); }} />
        </BlockingScreen>
      ) : suspended ? (
        <BlockingScreen owl="sad" title="Test paused due to violations" text={<>Waiting for your teacher&apos;s decision. Your answers and remaining time ({clock(remaining)}) are kept. This page updates by itself.</>} />
      ) : proctoring.fullscreenNeeded ? (
        <BlockingScreen dark icon="maximize" title="Fullscreen is required" text="This test must be taken in fullscreen. Leaving fullscreen is recorded as a violation. Your timer keeps running while this screen is shown.">
          <p className="font-fredoka text-3xl font-semibold tabular-nums text-owl-gold">{clock(remaining)}</p>
          <OwlButton label="Enter fullscreen" icon="maximize" tone="gold" onClick={() => void proctoring.enterFullscreen()} />
        </BlockingScreen>
      ) : showChecking && !timeUp ? (
        <BlockingScreen icon="shield" title="Checking examination status" text="Waiting for the server. Stay on this tab: your answers are kept while the connection recovers." />
      ) : null}
    </div>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-owl-line bg-owl-surface2 px-1 font-nunito text-[11px] font-extrabold text-owl-ink">{children}</kbd>;
}
