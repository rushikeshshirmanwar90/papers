"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  Badge,
  Button,
  Dialog,
  Empty,
  ErrorNote,
  Field,
  Loading,
  Panel,
  PhoneLinks,
  ResetPasswordDialog,
  Status,
  Table,
  Td,
  adminFetch,
  formatDate,
  formatNumber,
  timeAgo,
  useAdminData,
} from "../../../ui";

interface Person {
  id: string;
  name: string;
  email: string;
  phone: string;
  parentPhone: string;
  role: "tuition" | "teacher" | "student" | null;
  active: boolean;
  locked: boolean;
  invited: boolean;
  emailVerified: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  subjects: string[];
  program: string | null;
  standard: string | null;
  batch: string | null;
  tuition: { id: string; name: string; active: boolean } | null;
}

interface Profile {
  person: Person;
  account: {
    emailVerified: boolean;
    mustChangePassword: boolean;
    invitationStatus: "pending_send" | "sent" | "send_failed" | null;
    invitedAt: string | null;
    failedLogins: number;
    devices: { platform: string; updatedAt: string }[];
  };
  student?: {
    tests: {
      taken: number;
      averagePercent: number | null;
      attempts: { id: string; title: string; subject: string; score: number; maxScore: number; percent: number | null; correct: number; wrong: number; skipped: number; minutes: number; startedAt: string; submittedAt: string | null; endedForViolation: boolean }[];
    };
    practice: { answered: number; accuracy: number | null; last: string | null; bySubject: { subject: string; answered: number; accuracy: number | null }[] };
    engagement: { xp: number; level: number; streak: number; longestStreak: number; lastAnswerAt: string | null } | null;
  };
  teacher?: {
    batches: { id: string; name: string; subjects: string[] }[];
    tests: { id: string; title: string; subject: string; batch: string | null; opensAt: string; questions: number; submitted: number }[];
  };
}

const ROLE_LABEL = { tuition: "Tuition owner", teacher: "Teacher", student: "Student" } as const;
const percent = (p: number | null) => (p === null ? "–" : `${p}%`);

export default function PersonPage({ params }: { params: { id: string } }) {
  const router = useRouter();
  const { data, error, loading, reload } = useAdminData<Profile>(`/api/admin/users/${params.id}`);
  const [editing, setEditing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorNote message={error ?? "Couldn't load this person."} onRetry={reload} />;
  const { person: p, account, student, teacher } = data;

  const toggle = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await adminFetch(`/api/admin/users/${p.id}`, { method: "PATCH", body: { active: !p.active } });
      reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Couldn't change that.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div>
        <button type="button" onClick={() => router.back()} className="text-sm font-medium text-omr-lead hover:text-omr-ink">
          Back
        </button>
        <div className="mt-3 flex flex-wrap items-start justify-between gap-4 border-b border-omr-rule pb-5">
          <div>
            <h1 className="text-[28px] font-bold leading-tight">{p.name}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[15px] text-omr-lead">
              <span className="font-medium text-omr-ink">{p.role ? ROLE_LABEL[p.role] : "Not in a tuition"}</span>
              {p.tuition ? (
                <Link href={`/admin/tuitions/${p.tuition.id}`} className="hover:text-omr-pink">
                  {p.tuition.name}
                </Link>
              ) : null}
              <Status active={p.active} locked={p.locked} />
              {p.invited ? <Badge tone="pink">Not activated</Badge> : null}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setEditing(true)}>Edit contact details</Button>
            <Button variant="secondary" onClick={() => setResetting(true)}>{p.locked ? "Unlock and reset password" : "Reset password"}</Button>
            {p.role !== "tuition" ? (
              <Button variant={p.active ? "danger" : "primary"} onClick={toggle} busy={busy}>
                {p.active ? "Turn login off" : "Turn login on"}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      <ErrorNote message={actionError} />

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Contact">
          <dl className="grid grid-cols-[auto,1fr] items-center gap-x-6 gap-y-3 px-5 py-4 text-[15px]">
            <dt className="text-omr-lead">Email</dt>
            <dd className="flex flex-wrap items-center gap-x-3">
              <span className="font-medium">{p.email}</span>
              <a href={`mailto:${p.email}`} className="text-sm font-semibold text-omr-pink hover:text-omr-pink-dark">Email</a>
              {!account.emailVerified ? <Badge tone="fail">Not verified</Badge> : null}
            </dd>
            <dt className="text-omr-lead">Phone</dt>
            <dd>
              <PhoneLinks phone={p.phone} />
            </dd>
            {p.role === "student" ? (
              <>
                <dt className="text-omr-lead">Parent&apos;s phone</dt>
                <dd>
                  <PhoneLinks phone={p.parentPhone} />
                </dd>
              </>
            ) : null}
          </dl>
        </Panel>
        <Panel title={p.role === "student" ? "Study" : "Tuition"}>
          <dl className="grid grid-cols-[auto,1fr] gap-x-6 gap-y-2 px-5 py-4 text-[15px]">
            <dt className="text-omr-lead">Tuition</dt>
            <dd>
              {p.tuition ? (
                <Link href={`/admin/tuitions/${p.tuition.id}`} className="font-medium hover:text-omr-pink">
                  {p.tuition.name}
                </Link>
              ) : (
                "None"
              )}
              {p.tuition && !p.tuition.active ? <span className="ml-2 text-sm text-omr-fail">Turned off</span> : null}
            </dd>
            {p.role === "student" ? (
              <>
                <dt className="text-omr-lead">Batch</dt>
                <dd>{p.batch ?? "No batch"}</dd>
                <dt className="text-omr-lead">Program</dt>
                <dd>
                  {p.program ?? "Not set"}
                  {p.standard ? `, ${p.standard}` : ""}
                </dd>
              </>
            ) : null}
            {p.role === "teacher" ? (
              <>
                <dt className="text-omr-lead">Subjects</dt>
                <dd>{p.subjects.join(", ") || "None"}</dd>
              </>
            ) : null}
            <dt className="text-omr-lead">Joined</dt>
            <dd>{formatDate(p.createdAt)}</dd>
          </dl>
        </Panel>
      </div>

      <Panel title="Account">
        <dl className="grid gap-x-6 gap-y-2 px-5 py-4 text-[15px] sm:grid-cols-[auto,1fr,auto,1fr]">
          <dt className="text-omr-lead">Last login</dt>
          <dd>{timeAgo(p.lastLoginAt)}</dd>
          <dt className="text-omr-lead">Account</dt>
          <dd>
            {p.invited
              ? `Not activated yet${account.invitationStatus === "send_failed" ? " (invite email failed)" : account.invitedAt ? `, invited ${formatDate(account.invitedAt)}` : ""}`
              : account.mustChangePassword
                ? "Must change password at next login"
                : "Activated"}
          </dd>
          <dt className="text-omr-lead">Wrong passwords</dt>
          <dd>{p.locked ? "Locked out for now" : account.failedLogins ? `${account.failedLogins} in a row` : "None"}</dd>
          <dt className="text-omr-lead">Phones logged in</dt>
          <dd>{account.devices.length ? account.devices.map((d) => `${d.platform} (${timeAgo(d.updatedAt)})`).join(", ") : "None with notifications on"}</dd>
        </dl>
      </Panel>

      {student ? <StudentSections student={student} /> : null}
      {teacher ? <TeacherSections teacher={teacher} /> : null}

      <EditContactDialog open={editing} person={p} onClose={() => setEditing(false)} onSaved={reload} />
      <ResetPasswordDialog
        open={resetting}
        name={p.name}
        email={p.email}
        endpoint={`/api/admin/users/${p.id}/password`}
        onClose={() => {
          setResetting(false);
          reload();
        }}
      />
    </>
  );
}

function StudentSections({ student }: { student: NonNullable<Profile["student"]> }) {
  const { tests, practice, engagement } = student;
  const cells: [string, string, string?][] = [
    ["Tests taken", formatNumber(tests.taken)],
    ["Average score", percent(tests.averagePercent)],
    ["PYQs practised", formatNumber(practice.answered), practice.last ? `Last ${timeAgo(practice.last)}` : undefined],
    ["Practice accuracy", percent(practice.accuracy)],
    ["Streak", engagement ? `${engagement.streak} days` : "–", engagement ? `Best ${engagement.longestStreak}` : undefined],
    ["XP", engagement ? formatNumber(engagement.xp) : "–", engagement ? `Level ${engagement.level}` : undefined],
  ];
  return (
    <>
      <section aria-label="Progress" className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-omr-rule bg-omr-rule sm:grid-cols-3 lg:grid-cols-6">
        {cells.map(([label, value, note]) => (
          <div key={label} className="bg-omr-sheet px-5 py-4">
            <p className="text-sm text-omr-lead">{label}</p>
            <p className="mt-1 text-[24px] font-bold leading-none">{value}</p>
            {note ? <p className="mt-1.5 text-xs text-omr-lead">{note}</p> : null}
          </div>
        ))}
      </section>

      <Panel title="Test results" description="The latest 100 tests started.">
        <Table head={["Test", "Score", "Correct / wrong / skipped", "Time", "Submitted"]} empty={tests.attempts.length ? null : <Empty title="No tests taken yet" />}>
          {tests.attempts.map((a) => (
            <tr key={a.id}>
              <Td>
                <p className="font-semibold">{a.title}</p>
                {a.subject ? <p className="text-xs text-omr-lead">{a.subject}</p> : null}
              </Td>
              <Td className="whitespace-nowrap">
                {a.submittedAt ? (
                  <>
                    <span className="font-semibold">
                      {a.score} / {a.maxScore}
                    </span>
                    <span className="ml-2 text-omr-lead">{percent(a.percent)}</span>
                  </>
                ) : (
                  <span className="text-omr-lead">In progress</span>
                )}
                {a.endedForViolation ? (
                  <span className="ml-2">
                    <Badge tone="fail">Ended: left the test</Badge>
                  </span>
                ) : null}
              </Td>
              <Td className="whitespace-nowrap text-omr-lead">
                {a.correct} / {a.wrong} / {a.skipped}
              </Td>
              <Td className="whitespace-nowrap text-omr-lead">{a.minutes} min</Td>
              <Td className="whitespace-nowrap text-omr-lead">{a.submittedAt ? formatDate(a.submittedAt) : "–"}</Td>
            </tr>
          ))}
        </Table>
      </Panel>

      <Panel title="PYQ practice by subject">
        <Table head={["Subject", "Answered", "Accuracy"]} empty={practice.bySubject.length ? null : <Empty title="No practice yet" />}>
          {practice.bySubject.map((s) => (
            <tr key={s.subject}>
              <Td className="font-semibold">{s.subject}</Td>
              <Td className="text-right">{formatNumber(s.answered)}</Td>
              <Td className="w-1/2">
                <div className="flex items-center gap-3">
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-omr-rule">
                    <div className="h-full rounded-full bg-omr-pink" style={{ width: `${s.accuracy ?? 0}%` }} />
                  </div>
                  <span className="w-12 text-right">{percent(s.accuracy)}</span>
                </div>
              </Td>
            </tr>
          ))}
        </Table>
      </Panel>
    </>
  );
}

function TeacherSections({ teacher }: { teacher: NonNullable<Profile["teacher"]> }) {
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_1.6fr]">
      <Panel title="Teaches">
        <Table head={["Batch", "Subjects"]} empty={teacher.batches.length ? null : <Empty title="No batches yet" />}>
          {teacher.batches.map((b) => (
            <tr key={b.id}>
              <Td className="font-semibold">{b.name}</Td>
              <Td>{b.subjects.join(", ")}</Td>
            </tr>
          ))}
        </Table>
      </Panel>
      <Panel title="Tests set" description="The latest 50.">
        <Table head={["Test", "Batch", "Opens", "Submitted"]} empty={teacher.tests.length ? null : <Empty title="No tests set yet" />}>
          {teacher.tests.map((t) => (
            <tr key={t.id}>
              <Td>
                <p className="font-semibold">{t.title}</p>
                <p className="text-xs text-omr-lead">
                  {t.subject} · {t.questions} questions
                </p>
              </Td>
              <Td>{t.batch ?? <span className="text-omr-lead">Deleted batch</span>}</Td>
              <Td className="whitespace-nowrap text-omr-lead">{formatDate(t.opensAt)}</Td>
              <Td className="text-right">{t.submitted}</Td>
            </tr>
          ))}
        </Table>
      </Panel>
    </div>
  );
}

function EditContactDialog({ open, person, onClose, onSaved }: { open: boolean; person: Person; onClose: () => void; onSaved: () => void }) {
  const initial = () => ({ name: person.name, email: person.email, phone: person.phone, parentPhone: person.parentPhone });
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openedFor, setOpenedFor] = useState(false);
  if (open !== openedFor) {
    setOpenedFor(open);
    if (open) {
      setForm(initial());
      setError(null);
    }
  }
  const set = (key: keyof ReturnType<typeof initial>) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const save = async () => {
    if (!form.name.trim() || !form.email.trim()) return setError("Enter a name and email.");
    setBusy(true);
    setError(null);
    try {
      const body = person.role === "student" ? form : { name: form.name, email: form.email, phone: form.phone };
      await adminFetch(`/api/admin/users/${person.id}`, { method: "PATCH", body });
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="Edit contact details"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} busy={busy}>Save</Button>
        </>
      }
    >
      <Field label="Name" value={form.name} onChange={set("name")} required />
      <Field label="Email" value={form.email} onChange={set("email")} type="email" hint="They log in with this, so tell them if you change it." required />
      <Field label="Phone" value={form.phone} onChange={set("phone")} type="tel" />
      {person.role === "student" ? <Field label="Parent's phone" value={form.parentPhone} onChange={set("parentPhone")} type="tel" /> : null}
      <ErrorNote message={error} />
    </Dialog>
  );
}
