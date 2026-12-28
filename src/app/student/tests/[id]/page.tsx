"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Notice } from "@/components/exam/ExamParts";
import { Runner } from "@/components/exam/Runner";
import { BackLink, Intro, Review } from "@/components/exam/Screens";
import { examApi, errorText, setExamClient, usingLiveServer, type Attempt, type StudentUser, type TestAccess, type TestAnalytics, type TestQuestion, type TestSummary } from "@/lib/exam-client/api";
import { clearDraft, loadVisibility, saveVisibility, tabId } from "@/lib/exam-client/draft";
import { reopenVisibility } from "@/lib/exam-client/visibility";
import { enterFullscreen, exitFullscreen } from "@/lib/exam-client/use-proctoring";

type Phase =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "intro"; test: TestSummary; access?: TestAccess; attempt: Attempt | null }
  | { kind: "running"; test: TestSummary; attempt: Attempt; questions: TestQuestion[] }
  | { kind: "review"; test: TestSummary; attempt: Attempt; questions: TestQuestion[]; analytics?: TestAnalytics | null };

/** One test: intro → answering → review (pcmb-paper test-runner.tsx's phases). */
export default function TestPage({ params }: { params: { id: string } }) {
  const testId = params.id;
  const router = useRouter();
  const [user, setUser] = useState<StudentUser | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (u: StudentUser) => {
    // An away interval this browser kept but never reported (the tab was closed while hidden) is
    // reported before anything else, so reopening the test can't erase it (as in the app).
    const record = loadVisibility(u.id, testId);
    if (record) {
      const packet = reopenVisibility(record);
      saveVisibility(u.id, testId, { ...record, clientId: packet.clientId, sequence: packet.sequence, pending: packet.interruptions, open: null });
      await examApi.visibility(testId, packet).catch(() => null);
    }
    const { test, access, attempt, questions, analytics } = await examApi.test(testId);
    if (attempt?.state === "submitted") {
      clearDraft(u.id, testId);
      setPhase({ kind: "review", test, attempt, questions, analytics });
    } else setPhase({ kind: "intro", test, access, attempt });
  }, [testId]);

  useEffect(() => {
    let live = true;
    examApi
      .me()
      .then(({ user: u }) => {
        if (!live) return;
        setUser(u);
        return load(u);
      })
      .catch((e) => {
        if (!live) return;
        if ((e as { status?: number }).status === 401) router.replace(`/student/login?next=/student/tests/${testId}`);
        else setPhase({ kind: "error", message: errorText(e, "Couldn't open this test.") });
      });
    return () => {
      live = false;
    };
  }, [load, router, testId]);

  useEffect(() => () => exitFullscreen(), []);

  const start = async () => {
    if (phase.kind !== "intro") return;
    // Fullscreen must be asked for in the click itself, before anything is awaited.
    void enterFullscreen();
    setBusy(true);
    setError(null);
    try {
      setExamClient("");
      const { attempt, questions } = await examApi.start(testId);
      // Which browser tab has the test, before this page's first heartbeat: a second tab or device
      // that still has it on screen is recorded (see recordIntegrity).
      if (attempt.state === "in-progress" && !usingLiveServer()) await examApi.event(testId, { type: "session", tab: tabId(testId), resumeVersion: attempt.resumeVersion ?? 0 }).catch(() => null);
      if (attempt.state === "submitted") {
        exitFullscreen();
        setPhase({ kind: "review", test: phase.test, attempt, questions });
      } else if (!questions.length) {
        exitFullscreen();
        setError("This test has no questions yet. Tell your teacher.");
      } else setPhase({ kind: "running", test: phase.test, attempt, questions });
    } catch (e) {
      exitFullscreen();
      setError(errorText(e, "Couldn't start the test."));
    } finally {
      setBusy(false);
    }
  };

  const requestAccess = async () => {
    setBusy(true);
    setError(null);
    try {
      await examApi.requestAccess(testId);
      if (user) await load(user);
    } catch (e) {
      setError(errorText(e, "Couldn't send the request."));
    } finally {
      setBusy(false);
    }
  };

  const onSubmitted = useCallback((attempt: Attempt, questions: TestQuestion[]) => {
    exitFullscreen();
    setPhase((p) => (p.kind === "running" ? { kind: "review", test: p.test, attempt, questions } : p));
    // The review needs the released results (and analytics), which only the full test view has.
    void examApi.test(testId).then(({ test, attempt: a, questions: q, analytics }) => {
      if (a?.state === "submitted") setPhase({ kind: "review", test, attempt: a, questions: q, analytics });
    }).catch(() => {});
  }, [testId]);

  if (phase.kind === "loading") return <p className="py-16 text-center text-sm font-semibold text-owl-muted">Opening the test…</p>;
  if (phase.kind === "error") {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 py-8">
        <BackLink />
        <Notice tone="danger" icon="alert" title={phase.message} />
      </div>
    );
  }
  if (phase.kind === "intro") return <Intro test={phase.test} access={phase.access} attempt={phase.attempt} busy={busy} error={error} onStart={start} onRequestAccess={requestAccess} />;
  if (phase.kind === "review") return <Review test={phase.test} attempt={phase.attempt} questions={phase.questions} analytics={phase.analytics} />;
  if (!user) return null;
  return (
    <Runner
      key={phase.attempt.startedAt}
      test={phase.test}
      attempt={phase.attempt}
      questions={phase.questions}
      user={user}
      onSubmitted={onSubmitted}
      onExit={() => {
        exitFullscreen();
        router.push("/student");
      }}
    />
  );
}
