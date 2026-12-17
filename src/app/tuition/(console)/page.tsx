"use client";

import Link from "next/link";
import { Bubble, Empty, ErrorNote, LINK_BUTTON, Loading, Panel, Table, Td, formatDate, formatNumber, useAdminData } from "../../admin/ui";
import { classLabel, programLabel, type Batch } from "../../admin/(console)/tuitions/[id]/shared";
import { useOwner } from "./owner";
import { STATUS_LABEL, type TestSummary } from "./tests/shared";

type Coverage = Record<string, { covered: number; total: number; percent: number }>;

interface Overview {
  totals: { students: number; teachers: number; batches: number; unassignedStudents: number };
  batches: (Batch & { coverage: Coverage })[];
}

export default function DashboardPage() {
  const { user, pending } = useOwner();
  const { data, error, loading, reload } = useAdminData<Overview>("/api/tuition/overview");
  const tests = useAdminData<{ tests: TestSummary[] }>("/api/tests");

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorNote message={error ?? "Couldn't load your tuition."} onRetry={reload} />;

  const { totals, batches } = data;
  const testList = tests.data?.tests ?? [];
  const openTests = testList.filter((t) => t.status === "open").length;
  const missingTeacher = batches.filter((b) => b.subjects.some((s) => !b.teachers.some((t) => t.subject === s)));

  const attention: { text: string; href: string }[] = [];
  if (pending?.students) attention.push({ text: `${pending.students} student request${pending.students === 1 ? "" : "s"} waiting`, href: "/tuition/requests" });
  if (pending?.teachers) attention.push({ text: `${pending.teachers} teacher request${pending.teachers === 1 ? "" : "s"} waiting`, href: "/tuition/requests" });
  if (!batches.length) attention.push({ text: "No batches yet: create one to start enrolling", href: "/tuition/batches" });
  if (totals.unassignedStudents > 0) attention.push({ text: `${totals.unassignedStudents} student${totals.unassignedStudents === 1 ? " has" : "s have"} no batch`, href: "/tuition/students" });
  if (missingTeacher.length) attention.push({ text: `${missingTeacher.length} batch${missingTeacher.length === 1 ? " has a subject" : "es have subjects"} with no teacher`, href: "/tuition/batches" });
  if (!totals.teachers) attention.push({ text: "No teachers yet: add one or share the teacher joining code", href: "/tuition/teachers" });

  const cells: [string, number, string?][] = [
    ["Students", totals.students, totals.unassignedStudents > 0 ? `${totals.unassignedStudents} without a batch` : "All in a batch"],
    ["Teachers", totals.teachers],
    ["Batches", totals.batches],
    ["Requests waiting", pending ? pending.students + pending.teachers : 0],
    ["Tests open now", openTests, `${testList.length} set in all`],
  ];

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-omr-rule pb-5">
        <div>
          <h1 className="text-[28px] font-bold leading-tight tracking-[-0.01em]">{user?.tuition.name || "Your tuition"}</h1>
          <p className="mt-1.5 text-[15px] text-omr-lead">{user ? `Welcome back, ${user.name.split(" ")[0] || "there"}.` : " "}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/tuition/batches" className={LINK_BUTTON}>Create a batch</Link>
          <Link
            href="/tuition/requests"
            className="inline-flex items-center rounded-lg border border-omr-rule bg-omr-sheet px-4 py-2 text-sm font-semibold hover:border-omr-lead/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-omr-pink"
          >
            Review requests
          </Link>
        </div>
      </div>

      <section aria-label="Totals" className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-omr-rule bg-omr-rule sm:grid-cols-3 lg:grid-cols-5">
        {cells.map(([label, value, note]) => (
          <div key={label} className="bg-omr-sheet px-5 py-4">
            <p className="text-sm text-omr-lead">{label}</p>
            <p className="mt-1 text-[26px] font-bold leading-none">{formatNumber(value)}</p>
            {note ? <p className="mt-1.5 text-xs text-omr-lead">{note}</p> : null}
          </div>
        ))}
      </section>

      <div className="grid gap-6 lg:grid-cols-[1fr_1.4fr]">
        <Panel title="Needs attention">
          {attention.length ? (
            <ul className="divide-y divide-omr-rule">
              {attention.map((a) => (
                <li key={a.text}>
                  <Link href={a.href} className="flex w-full items-center gap-3 px-5 py-3 text-left text-[15px] hover:bg-omr-paper/60">
                    <Bubble on tone="pink" size={10} />
                    <span className="flex-1">{a.text}</span>
                    <span className="text-sm text-omr-pink">Open</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="All clear">No requests waiting and every student has a batch.</Empty>
          )}
        </Panel>

        <Panel title="Syllabus covered" description="Teachers mark topics as done in the app." actions={<Link href="/tuition/batches" className="text-sm font-semibold text-omr-pink hover:text-omr-pink-dark">Manage</Link>}>
          <Table head={["Batch", "Students", "Covered"]} empty={batches.length ? null : <Empty title="No batches yet" />}>
            {batches.map((b) => (
              <tr key={b.id}>
                <Td>
                  <p className="font-semibold">{b.name}</p>
                  <p className="text-xs text-omr-lead">
                    {programLabel(b.program)} · {classLabel(b)}
                  </p>
                </Td>
                <Td className="text-right font-semibold">{formatNumber(b.studentCount)}</Td>
                <Td>
                  <div className="space-y-1.5">
                    {b.subjects.map((s) => {
                      const c = b.coverage[s];
                      const pct = c ? Math.round(c.percent) : 0;
                      return (
                        <div key={s} className="flex items-center gap-2 text-xs">
                          <span className="w-20 shrink-0 text-omr-lead">{s}</span>
                          <span className="h-1.5 min-w-[60px] flex-1 overflow-hidden rounded-full bg-omr-paper" aria-hidden>
                            <span className="block h-full rounded-full bg-omr-pink" style={{ width: `${pct}%` }} />
                          </span>
                          <span className="w-9 text-right font-medium">{pct}%</span>
                        </div>
                      );
                    })}
                  </div>
                </Td>
              </tr>
            ))}
          </Table>
        </Panel>
      </div>

      <Panel title="Recent tests" actions={<Link href="/tuition/tests" className="text-sm font-semibold text-omr-pink hover:text-omr-pink-dark">All tests</Link>}>
        <ErrorNote message={tests.error} onRetry={tests.reload} />
        {tests.loading && !tests.data ? (
          <Loading />
        ) : (
          <Table head={["Test", "Batch", "Status", "Opens", "Submitted"]} empty={testList.length ? null : <Empty title="No tests yet">Teachers set tests for their batches in the app.</Empty>}>
            {testList.slice(0, 6).map((t) => (
              <tr key={t.id}>
                <Td>
                  <p className="font-semibold">{t.title}</p>
                  <p className="text-xs text-omr-lead">{t.subject}{t.teacher.name ? ` · ${t.teacher.name}` : ""}</p>
                </Td>
                <Td className="text-omr-lead">{(t.batches?.length ? t.batches.map((b) => b.name) : [t.batch.name]).join(", ") || "Former batch"}</Td>
                <Td>{STATUS_LABEL[t.status]}</Td>
                <Td className="whitespace-nowrap text-omr-lead">{formatDate(t.opensAt)}</Td>
                <Td className="text-right">
                  {t.submitted}
                  {t.batchStudents ? <span className="text-omr-lead"> / {t.batchStudents}</span> : null}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
    </>
  );
}
