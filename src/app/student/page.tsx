"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Chip, Notice } from "@/components/exam/ExamParts";
import { Icon, OwlImage } from "@/components/exam/Icon";
import { examApi, errorText, type StudentTest, type StudentUser } from "@/lib/exam-client/api";
import { statusAt, untilLabel, useNow, whenLabel } from "@/lib/exam-client/format";

/** How often the list is fetched again while it is on screen, so a test the teacher just set shows up. */
const REFRESH_MS = 30_000;

/** My tests: what's open now, coming up, and done. */
export default function StudentHome() {
  const router = useRouter();
  const [user, setUser] = useState<StudentUser | null>(null);
  const [tests, setTests] = useState<StudentTest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const now = useNow(10_000);
  const loading = useRef(false);

  const refresh = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    setRefreshing(true);
    try {
      setTests(await examApi.tests());
      setError(null);
    } catch (e) {
      // A failed refresh keeps the list already shown.
      setError(errorText(e, "Couldn't load your tests."));
    } finally {
      loading.current = false;
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let live = true;
    examApi
      .me()
      .then(({ user: u }) => {
        if (!live) return;
        setUser(u);
        return refresh();
      })
      .catch((e) => {
        if (!live) return;
        if ((e as { status?: number }).status === 401) router.replace("/student/login");
        else setError(errorText(e, "Couldn't load your tests."));
      });
    return () => {
      live = false;
    };
  }, [router, refresh]);

  // Kept current: every 30 s while the page is showing, and on coming back to it.
  useEffect(() => {
    if (!user) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, REFRESH_MS);
    const onBack = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("focus", onBack);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("focus", onBack);
    };
  }, [user, refresh]);

  // A test that opens while the list is showing moves to "Open now" at once; the list is then fetched again.
  const nextOpening = (tests ?? []).map((t) => new Date(t.opensAt).getTime()).filter((at) => at > Date.now()).sort((a, b) => a - b)[0];
  useEffect(() => {
    if (!nextOpening) return;
    const timer = window.setTimeout(() => void refresh(), Math.min(nextOpening - Date.now() + 500, 2 ** 31 - 1));
    return () => window.clearTimeout(timer);
  }, [nextOpening, refresh]);

  const logout = async () => {
    await examApi.logout().catch(() => {});
    router.replace("/student/login");
  };

  const status = (t: StudentTest) => statusAt(t, now);
  const open = (tests ?? []).filter((t) => status(t) === "open" && t.mine?.state !== "submitted");
  // In progress first, then the ones closing soonest (as in the app).
  open.sort((a, b) => Number(b.mine?.state === "in-progress") - Number(a.mine?.state === "in-progress") || (a.closesAt ? new Date(a.closesAt).getTime() : Infinity) - (b.closesAt ? new Date(b.closesAt).getTime() : Infinity));
  const later = (tests ?? []).filter((t) => status(t) === "scheduled").sort((a, b) => new Date(a.opensAt).getTime() - new Date(b.opensAt).getTime());
  const done = (tests ?? []).filter((t) => t.mine?.state === "submitted" || (status(t) === "closed" && t.mine));

  return (
    <div className="flex flex-1 flex-col">
      <header className="border-b-[1.5px] border-owl-line bg-owl-surface">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/quest/mark.png" alt="" width={24} height={28} />
          <div className="min-w-0 flex-1">
            <p className="font-fredoka text-lg font-semibold leading-5">Quest</p>
            {user ? <p className="truncate text-xs font-semibold text-owl-muted">{user.name} · {user.tuition.name}</p> : null}
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing || !user}
            aria-label="Refresh"
            className="rounded-full border-[1.5px] border-owl-line p-2 hover:bg-owl-surface2 disabled:opacity-60"
          >
            <Icon name="sync" size={15} className={refreshing ? "animate-spin" : ""} />
          </button>
          <button type="button" onClick={logout} className="flex items-center gap-1.5 rounded-full border-[1.5px] border-owl-line px-3 py-1.5 font-nunito text-sm font-extrabold hover:bg-owl-surface2">
            <Icon name="logout" size={15} />Log out
          </button>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6">
        {error ? <Notice tone="danger" icon="alert" title={error} onDismiss={tests ? () => setError(null) : undefined} /> : null}
        {!tests && !error ? <p className="py-10 text-center text-sm font-semibold text-owl-muted">Loading your tests…</p> : null}
        {tests && open.length + later.length + done.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <OwlImage mood="moon" width={130} />
            <p className="font-fredoka text-xl font-semibold">No tests right now</p>
            <p className="text-sm text-owl-muted">When your teacher sets one, it shows here and in the app. This page checks every 30 seconds.</p>
          </div>
        ) : null}
        <TestGroup title="Open now" tests={open} now={now} status={status} />
        <TestGroup title="Coming up" tests={later} now={now} status={status} />
        <TestGroup title="Done" tests={done} now={now} status={status} />
      </main>
    </div>
  );
}

function TestGroup({ title, tests, now, status }: { title: string; tests: StudentTest[]; now: number; status: (t: StudentTest) => "scheduled" | "open" | "closed" }) {
  if (!tests.length) return null;
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="font-nunito text-xs font-extrabold uppercase tracking-[0.7px] text-owl-muted">{title}</h2>
      {tests.map((t) => {
        const s = status(t);
        const closesSoon = s === "open" && t.closesAt && new Date(t.closesAt).getTime() - now < 60 * 60_000;
        const body = (
          <>
            <div className="min-w-0 flex-1">
              <p className="truncate font-fredoka text-lg font-semibold leading-6">{t.title}</p>
              <p className="mt-0.5 truncate text-sm font-semibold text-owl-muted">
                {[t.subject || "Mixed subjects", `${t.questionCount} questions`, `${t.durationMinutes} min`].join(" · ")}
              </p>
              <p className={`mt-1 text-xs font-semibold ${closesSoon ? "text-owl-orange-ink" : "text-owl-muted"}`}>
                {s === "scheduled"
                  ? `Opens ${new Date(t.opensAt).getTime() - now < 60 * 60_000 ? untilLabel(t.opensAt, now) : whenLabel(t.opensAt, now)}`
                  : !t.closesAt
                  ? "No closing time"
                  : s === "open"
                  ? `Closes ${closesSoon ? untilLabel(t.closesAt, now) : whenLabel(t.closesAt, now)}`
                  : `Closed ${whenLabel(t.closesAt, now)}`}
              </p>
            </div>
            {t.mine?.state === "submitted" ? (
              <Chip label={t.mine.score !== null ? `${t.mine.score} / ${t.maxScore}` : "Submitted"} tone="green" />
            ) : t.mine?.state === "suspended" ? (
              <Chip label="Paused" tone="orange" />
            ) : t.mine?.state === "in-progress" ? (
              <Chip label="In progress" tone="gold" />
            ) : s === "open" && t.access && !t.access.allowed ? (
              <Chip label={t.access.request === "pending" ? "Access requested" : "Needs permission"} tone="slate" icon="lock" />
            ) : s === "open" ? (
              <Chip label="Live" tone="green" />
            ) : s === "scheduled" ? (
              <Chip label="Upcoming" tone="slate" />
            ) : null}
            {s !== "scheduled" ? <Icon name="right" size={18} className="text-owl-muted" /> : null}
          </>
        );
        const style = "flex items-center gap-3 rounded-[22px] border-[1.5px] border-owl-line bg-owl-surface p-4 shadow-owl";
        // An upcoming test can't be opened before it opens (the server refuses), so it isn't a link until then.
        return s === "scheduled" ? (
          <div key={t.id} className={`${style} opacity-80`}>{body}</div>
        ) : (
          <Link key={t.id} href={`/student/tests/${t.id}`} className={`${style} transition hover:border-owl-gold focus-visible:outline focus-visible:outline-2 focus-visible:outline-owl-navy`}>
            {body}
          </Link>
        );
      })}
    </section>
  );
}
