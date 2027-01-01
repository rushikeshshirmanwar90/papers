"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Bubble, Choice, Empty, ErrorNote, Loading, Panel, Table, Td, formatDate, formatNumber, timeAgo, useAdminData } from "../../../ui";
import { PlanBadge, formatDay, planSummary, type PlanView } from "../../../plans";
import { AnnouncementsTab } from "./announcements";
import { BatchesTab } from "./batches";
import { RequestsTab } from "./requests";
import { SettingsTab, type OwnerLogin, type TuitionInfo } from "./settings";
import { StudentsTab } from "./students";
import { TeachersTab } from "./teachers";

interface Person {
  id: string;
  name: string;
  email: string;
  active: boolean;
  lastLoginAt: string | null;
}

interface TuitionDetail {
  tuition: TuitionInfo;
  plan: PlanView;
  login: OwnerLogin | null;
  pending: { teachers: number; students: number };
  batches: { id: string; name: string; program?: string; track: string; academicYear?: string | null; standard: string | null; subjects: string[]; teachers: string[]; students: number }[];
  teachers: (Person & { subjects: string[] })[];
  students: (Person & { batch: string | null })[];
  tests: { id: string; title: string; batch: string | null; questions: number; opensAt: string; closesAt: string | null; submitted: number }[];
}

const TABS = ["overview", "students", "teachers", "batches", "requests", "tests", "announcements", "settings"] as const;
type Tab = (typeof TABS)[number];

function Workspace({ id }: { id: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const raw = params.get("tab");
  const tab: Tab = (TABS as readonly string[]).includes(raw ?? "") ? (raw as Tab) : "overview";
  const setTab = (t: Tab) => router.replace(t === "overview" ? `/admin/tuitions/${id}` : `/admin/tuitions/${id}?tab=${t}`, { scroll: false });

  const { data, error, loading, reload } = useAdminData<TuitionDetail>(`/api/admin/tuitions/${id}`);
  if (loading && !data) return <Loading />;
  if (!data) return <ErrorNote message={error ?? "Couldn't load this tuition."} onRetry={reload} />;
  const { tuition, login, plan } = data;
  const pending = data.pending.teachers + data.pending.students;
  // Owner routes run as the owner's login; without one, only what the admin API covers works.
  const managed = !!login;

  return (
    <>
      <div>
        <Link href="/admin/tuitions" className="text-sm font-medium text-omr-lead hover:text-omr-ink">
          All tuitions
        </Link>
        <div className="mt-3 border-b border-omr-rule pb-5">
          <h1 className="text-[28px] font-bold leading-tight">{tuition.name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[15px] text-omr-lead">
            <PlanBadge plan={plan} />
            <span>{planSummary(plan)}</span>
            <span>Registered {formatDate(tuition.createdAt)}</span>
            {login ? <span>Owner: {login.name}{login.setUp ? "" : " (not set up yet)"}</span> : null}
            {tuition.city || tuition.address ? <span>{[tuition.city, tuition.state].filter(Boolean).join(", ") || tuition.address}</span> : null}
          </div>
        </div>
      </div>

      {!tuition.active ? (
        <p className="rounded-lg border border-omr-fail/25 bg-omr-fail-soft px-4 py-3 text-[15px] text-omr-fail">
          This tuition is suspended: its owner, teachers and students can&apos;t log in. You can still manage it here. Lift the suspension from Settings.
        </p>
      ) : plan.state === "expired" ? (
        <p className="rounded-lg border border-omr-fail/25 bg-omr-fail-soft px-4 py-3 text-[15px] text-omr-fail">
          Its plan has expired: teachers and students can&apos;t log in, and the owner sees only the Renew screen. Extend the plan from Settings.
        </p>
      ) : plan.state === "grace" ? (
        <p className="rounded-lg border border-omr-fail/25 bg-omr-fail-soft px-4 py-3 text-[15px] text-omr-fail">
          Its plan ended on {formatDay(plan.validTill)}. Everything works until {formatDay(plan.graceEndsOn)} (grace days); after that it stops.
        </p>
      ) : null}
      {!managed ? (
        <p className="rounded-lg border border-omr-rule bg-omr-sheet px-4 py-3 text-[15px]">This tuition has no owner login, so its students, teachers and batches can only be viewed, not changed.</p>
      ) : null}

      <div className="overflow-x-auto">
        <Choice<Tab>
          label="Section"
          value={tab}
          onChange={setTab}
          options={[
            { value: "overview", label: "Overview" },
            { value: "students", label: `Students (${data.students.length})` },
            { value: "teachers", label: `Teachers (${data.teachers.length})` },
            { value: "batches", label: `Batches (${data.batches.length})` },
            { value: "requests", label: pending ? `Requests (${pending})` : "Requests" },
            { value: "tests", label: `Tests (${data.tests.length})` },
            { value: "announcements", label: "Announcements" },
            { value: "settings", label: "Settings" },
          ]}
        />
      </div>

      {tab === "overview" || (!managed && !["tests", "settings"].includes(tab)) ? (
        <Overview data={data} go={setTab} />
      ) : tab === "students" ? (
        <StudentsTab tuitionId={id} tuitionName={tuition.name} onChanged={reload} />
      ) : tab === "teachers" ? (
        <TeachersTab tuitionId={id} tuitionName={tuition.name} onChanged={reload} />
      ) : tab === "batches" ? (
        <BatchesTab tuitionId={id} onChanged={reload} />
      ) : tab === "requests" ? (
        <RequestsTab tuitionId={id} onChanged={reload} />
      ) : tab === "tests" ? (
        <TestsTable tests={data.tests} />
      ) : tab === "announcements" ? (
        <AnnouncementsTab tuitionId={id} ownerName={login?.name ?? null} />
      ) : (
        <SettingsTab tuition={tuition} login={login} people={{ teachers: data.teachers.length, students: data.students.length }} onChanged={reload} />
      )}
    </>
  );
}

function Overview({ data, go }: { data: TuitionDetail; go: (t: Tab) => void }) {
  const weekAgo = Date.now() - 7 * 86400000;
  const activeWeek = [...data.teachers, ...data.students].filter((p) => p.lastLoginAt && new Date(p.lastLoginAt).getTime() > weekAgo).length;
  const noBatch = data.students.filter((s) => !s.batch).length;
  const noTeacher = data.batches.filter((b) => b.subjects.some((s) => !b.teachers.some((t) => t.endsWith(`(${s})`))));
  const neverLogged = data.students.filter((s) => !s.lastLoginAt).length;
  const pending = data.pending.teachers + data.pending.students;

  const cells: [string, number, string?][] = [
    ["Students", data.students.length, `${data.students.filter((s) => s.active).length} with login on`],
    ["Teachers", data.teachers.length, `${data.teachers.filter((t) => t.active).length} with login on`],
    ["Batches", data.batches.length],
    ["Requests waiting", pending],
    ["Tests set", data.tests.length, `${data.tests.reduce((n, t) => n + t.submitted, 0)} submissions`],
    ["Logged in this week", activeWeek],
  ];

  const attention: { text: string; tab: Tab }[] = [];
  if (data.pending.students) attention.push({ text: `${data.pending.students} student request${data.pending.students === 1 ? "" : "s"} waiting`, tab: "requests" });
  if (data.pending.teachers) attention.push({ text: `${data.pending.teachers} teacher request${data.pending.teachers === 1 ? "" : "s"} waiting`, tab: "requests" });
  if (noBatch) attention.push({ text: `${noBatch} student${noBatch === 1 ? " has" : "s have"} no batch`, tab: "students" });
  if (noTeacher.length) attention.push({ text: `${noTeacher.length} batch${noTeacher.length === 1 ? " has a subject" : "es have subjects"} with no teacher`, tab: "batches" });
  if (neverLogged) attention.push({ text: `${neverLogged} student${neverLogged === 1 ? " has" : "s have"} never logged in`, tab: "students" });
  if (!data.batches.length) attention.push({ text: "No batches yet: create one to start enrolling", tab: "batches" });

  return (
    <>
      <section aria-label="Totals" className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-omr-rule bg-omr-rule sm:grid-cols-3 lg:grid-cols-6">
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
                  <button type="button" onClick={() => go(a.tab)} className="flex w-full items-center gap-3 px-5 py-3 text-left text-[15px] hover:bg-omr-paper/60">
                    <Bubble on tone="pink" size={10} />
                    <span className="flex-1">{a.text}</span>
                    <span className="text-sm text-omr-pink">Open</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="All clear">No requests waiting and every student has a batch.</Empty>
          )}
        </Panel>
        <Panel title="Batches" actions={<button type="button" onClick={() => go("batches")} className="text-sm font-semibold text-omr-pink hover:text-omr-pink-dark">Manage</button>}>
          <Table head={["Batch", "Program", "Students"]} empty={data.batches.length ? null : <Empty title="No batches yet" />}>
            {data.batches.map((b) => (
              <tr key={b.id}>
                <Td className="font-semibold">{b.name}</Td>
                <Td className="text-omr-lead">
                  {b.program ?? b.track}
                  {b.standard ? `, ${b.standard}` : ""}
                  {b.academicYear ? `, ${b.academicYear}` : ""}
                </Td>
                <Td className="text-right font-semibold">{formatNumber(b.students)}</Td>
              </tr>
            ))}
          </Table>
        </Panel>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Recent tests" actions={<button type="button" onClick={() => go("tests")} className="text-sm font-semibold text-omr-pink hover:text-omr-pink-dark">All tests</button>}>
          <Table head={["Test", "Opened", "Submitted"]} empty={data.tests.length ? null : <Empty title="No tests yet">Teachers set tests in the app.</Empty>}>
            {data.tests.slice(0, 5).map((t) => (
              <tr key={t.id}>
                <Td>
                  <p className="font-semibold">{t.title}</p>
                  <p className="text-xs text-omr-lead">{t.batch ?? "Deleted batch"}</p>
                </Td>
                <Td className="whitespace-nowrap text-omr-lead">{formatDate(t.opensAt)}</Td>
                <Td className="text-right">{t.submitted}</Td>
              </tr>
            ))}
          </Table>
        </Panel>
        <Panel title="Recently active">
          <Table head={["Person", "Role", "Last login"]} empty={null}>
            {[...data.teachers.map((t) => ({ ...t, role: "Teacher" })), ...data.students.map((s) => ({ ...s, role: "Student" }))]
              .filter((p) => p.lastLoginAt)
              .sort((a, b) => new Date(b.lastLoginAt!).getTime() - new Date(a.lastLoginAt!).getTime())
              .slice(0, 6)
              .map((p) => (
                <tr key={p.id}>
                  <Td>
                    <Link href={`/admin/people/${p.id}`} className="font-semibold hover:text-omr-pink">
                      {p.name}
                    </Link>
                    <p className="text-xs text-omr-lead">{p.email}</p>
                  </Td>
                  <Td className="text-omr-lead">{p.role}</Td>
                  <Td className="whitespace-nowrap text-omr-lead">{timeAgo(p.lastLoginAt)}</Td>
                </tr>
              ))}
          </Table>
          {![...data.teachers, ...data.students].some((p) => p.lastLoginAt) ? <Empty title="Nobody has logged in yet" /> : null}
        </Panel>
      </div>
    </>
  );
}

function TestsTable({ tests }: { tests: TuitionDetail["tests"] }) {
  return (
    <Panel description="The latest 50 tests teachers set. Tests are made and marked in the app.">
      <Table head={["Test", "Batch", "Questions", "Opens", "Closes", "Submitted"]} empty={tests.length ? null : <Empty title="No tests yet">Teachers set tests for their batches in the app.</Empty>}>
        {tests.map((t) => (
          <tr key={t.id}>
            <Td className="font-semibold">{t.title}</Td>
            <Td>{t.batch ?? <span className="text-omr-lead">Deleted batch</span>}</Td>
            <Td className="text-right">{t.questions}</Td>
            <Td className="whitespace-nowrap text-omr-lead">{formatDate(t.opensAt)}</Td>
            <Td className="whitespace-nowrap text-omr-lead">{t.closesAt ? formatDate(t.closesAt) : "No end"}</Td>
            <Td className="text-right">
              <span className="inline-flex items-center gap-2">
                <Bubble on={t.submitted > 0} size={10} />
                {t.submitted}
              </span>
            </Td>
          </tr>
        ))}
      </Table>
    </Panel>
  );
}

export default function TuitionWorkspacePage({ params }: { params: { id: string } }) {
  return (
    <Suspense>
      <Workspace id={params.id} />
    </Suspense>
  );
}
