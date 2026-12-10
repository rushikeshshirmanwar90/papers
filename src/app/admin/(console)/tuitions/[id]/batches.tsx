"use client";

import { useState } from "react";
import {
  Badge,
  Button,
  Checkboxes,
  ConfirmDialog,
  Dialog,
  Empty,
  ErrorNote,
  Field,
  Loading,
  Panel,
  Select,
  adminFetch,
  formatDate,
  formatNumber,
  useAdminData,
} from "../../../ui";
import { OFFERED, PROGRAM_LABEL, PROGRAM_SUBJECTS, academicYears, classLabel, errorText, programLabel, type Batch, type ProgramKey, type Subject, type Teacher } from "./shared";

interface TeachersData {
  teachers: Teacher[];
  self: Teacher;
}

const hours = (m: number) => (m ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""} a week` : "No class times");

export function BatchesTab({ tuitionId, onChanged }: { tuitionId: string; onChanged: () => void }) {
  const { data, error, loading, reload } = useAdminData<{ batches: Batch[] }>("/api/tuition/batches", tuitionId);
  const teachers = useAdminData<TeachersData>("/api/tuition/teachers", tuitionId);
  const [editing, setEditing] = useState<Batch | "new" | null>(null);
  const [removing, setRemoving] = useState<Batch | null>(null);
  const [inviting, setInviting] = useState<Batch | null>(null);
  const list = data?.batches ?? [];
  const changed = () => {
    reload();
    onChanged();
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[15px] text-omr-lead">Batches group students by program and class. Students join one with its joining code, or are put in one from Students.</p>
        <Button onClick={() => setEditing("new")}>Create a batch</Button>
      </div>
      <ErrorNote message={error} onRetry={reload} />
      {loading && !data ? (
        <Panel>
          <Loading />
        </Panel>
      ) : !list.length ? (
        <Panel>
          <Empty title="No batches yet">Create the first one to start enrolling students.</Empty>
        </Panel>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {list.map((b) => (
            <section key={b.id} className="flex flex-col rounded-xl border border-omr-rule bg-omr-sheet">
              <div className="flex items-start justify-between gap-3 border-b border-omr-rule px-5 py-3.5">
                <div>
                  <h3 className="text-[16px] font-semibold">{b.name}</h3>
                  <p className="mt-0.5 text-sm text-omr-lead">
                    {programLabel(b.program)} · {classLabel(b)}
                    {b.academicYear ? ` · ${b.academicYear}` : ""}
                  </p>
                </div>
                <p className="text-right">
                  <span className="block text-[22px] font-bold leading-none">{formatNumber(b.studentCount)}</span>
                  <span className="text-xs text-omr-lead">students</span>
                </p>
              </div>
              <dl className="flex-1 space-y-2 px-5 py-4 text-sm">
                {b.subjects.map((s) => {
                  const who = b.teachers.filter((t) => t.subject === s).map((t) => t.name);
                  return (
                    <div key={s} className="flex justify-between gap-3">
                      <dt className="text-omr-lead">{s}</dt>
                      <dd className="text-right">{who.length ? who.join(", ") : <Badge tone="fail">No teacher</Badge>}</dd>
                    </div>
                  );
                })}
                <div className="flex justify-between gap-3 border-t border-omr-rule pt-2 text-omr-lead">
                  <span>{b.venue || "No venue set"}</span>
                  <span>{hours(b.weeklyMinutes)}</span>
                </div>
              </dl>
              <div className="flex flex-wrap gap-x-4 border-t border-omr-rule px-5 py-2.5">
                <Button variant="quiet" onClick={() => setEditing(b)}>Edit</Button>
                <Button variant="quiet" onClick={() => setInviting(b)}>Joining code</Button>
                <Button variant="quiet" onClick={() => setRemoving(b)}>Delete</Button>
              </div>
            </section>
          ))}
        </div>
      )}

      <BatchDialog open={editing !== null} batch={editing === "new" ? null : editing} teachers={teachers.data} tuitionId={tuitionId} onClose={() => setEditing(null)} onSaved={changed} />
      <InviteDialog batch={inviting} tuitionId={tuitionId} onClose={() => setInviting(null)} />
      <ConfirmDialog
        open={!!removing}
        title={`Delete ${removing?.name ?? ""}?`}
        confirmLabel="Delete batch"
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          await adminFetch(`/api/tuition/batches/${removing!.id}`, { method: "DELETE", tuitionId });
          changed();
        }}
      >
        <p>
          Its timetable, syllabus progress and announcements sent only to it are deleted. Its {removing?.studentCount ?? 0} student{removing?.studentCount === 1 ? "" : "s"} stay in the tuition without a batch, and
          test history is kept.
        </p>
      </ConfirmDialog>
    </>
  );
}

type Assigned = Record<Subject, string[]>;
const noneAssigned = (): Assigned => ({ Physics: [], Chemistry: [], Mathematics: [], Biology: [] });

function BatchDialog({ open, batch, teachers, tuitionId, onClose, onSaved }: { open: boolean; batch: Batch | null; teachers: TeachersData | null; tuitionId: string; onClose: () => void; onSaved: () => void }) {
  const years = academicYears();
  const [form, setForm] = useState({ name: "", program: "JEE" as ProgramKey, standard: "11th", academicYear: years[1], venue: "" });
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [assigned, setAssigned] = useState<Assigned>(noneAssigned());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [openedFor, setOpenedFor] = useState(false);
  if (open !== openedFor) {
    setOpenedFor(open);
    if (open) {
      if (batch) {
        const program = batch.program ?? "JEE";
        setForm({ name: batch.name, program, standard: batch.standard ?? (batch.bothStandards ? "both" : ""), academicYear: batch.academicYear ?? "", venue: batch.venue });
        setSubjects(batch.subjects);
        const a = noneAssigned();
        batch.teachers.forEach((t) => a[t.subject].push(t.teacherId));
        setAssigned(a);
      } else {
        setForm({ name: "", program: "JEE", standard: "11th", academicYear: years[1], venue: "" });
        setSubjects(PROGRAM_SUBJECTS.JEE);
        setAssigned(noneAssigned());
      }
      setError(null);
    }
  }

  const setProgram = (program: ProgramKey) => {
    setForm((f) => ({ ...f, program }));
    setSubjects(PROGRAM_SUBJECTS[program]);
  };
  const programs: ProgramKey[] = batch?.program && !OFFERED.includes(batch.program) ? [...OFFERED, batch.program] : OFFERED;
  const yearOptions = form.academicYear && !years.includes(form.academicYear) ? [form.academicYear, ...years] : years;
  const people = teachers ? [...teachers.teachers.map((t) => (t.active ? t : { ...t, name: `${t.name} (login off)` })), { ...teachers.self, name: `${teachers.self.name} (owner)` }] : [];

  const save = async () => {
    if (!form.name.trim()) return setError("Give the batch a name.");
    if (!form.standard) return setError("Choose the class: 11th, 12th or both.");
    if (!subjects.length) return setError("Pick at least one subject.");
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: form.name,
        program: form.program,
        standard: form.standard,
        ...(form.academicYear ? { academicYear: form.academicYear } : {}),
        venue: form.venue,
        subjects,
        teachers: subjects.flatMap((s) => assigned[s].map((teacherId) => ({ teacherId, subject: s }))),
      };
      await adminFetch(batch ? `/api/tuition/batches/${batch.id}` : "/api/tuition/batches", { method: batch ? "PATCH" : "POST", body, tuitionId });
      onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e, "Couldn't save the batch."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={batch ? `Edit ${batch.name}` : "Create a batch"}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} busy={busy}>{batch ? "Save changes" : "Create batch"}</Button>
        </>
      }
    >
      <Field label="Name" value={form.name} onChange={(v) => setForm((f) => ({ ...f, name: v }))} placeholder="e.g. JEE 11th Morning" required />
      <div className="grid gap-4 sm:grid-cols-3">
        <Select<ProgramKey> label="Program" value={form.program} onChange={setProgram} options={programs.map((p) => ({ value: p, label: PROGRAM_LABEL[p] }))} />
        <Select
          label="Class"
          value={form.standard}
          onChange={(v) => setForm((f) => ({ ...f, standard: v }))}
          options={[...(form.standard ? [] : [{ value: "", label: "Choose…" }]), { value: "11th", label: "11th" }, { value: "12th", label: "12th" }, { value: "both", label: "11th & 12th" }]}
        />
        <Select label="Academic year" value={form.academicYear} onChange={(v) => setForm((f) => ({ ...f, academicYear: v }))} options={yearOptions.map((y) => ({ value: y, label: y }))} />
      </div>
      <Field label="Venue" value={form.venue} onChange={(v) => setForm((f) => ({ ...f, venue: v }))} placeholder="Room or branch" />
      <Checkboxes<Subject> label="Subjects" options={PROGRAM_SUBJECTS[form.program].map((s) => ({ value: s, label: s }))} value={subjects} onChange={setSubjects} />
      <div className="space-y-3 rounded-lg border border-omr-rule px-4 py-3">
        <p className="text-sm font-medium">Teachers</p>
        {!teachers ? (
          <p className="text-sm text-omr-lead">Loading teachers…</p>
        ) : (
          subjects.map((s) => (
            <Checkboxes<string>
              key={s}
              label={s}
              options={people.map((t) => ({ value: t.id, label: t.name }))}
              value={assigned[s]}
              onChange={(ids) => setAssigned((a) => ({ ...a, [s]: ids }))}
            />
          ))
        )}
      </div>
      <p className="text-xs text-omr-lead">Class times are set in the app&apos;s timetable.</p>
      <ErrorNote message={error} />
    </Dialog>
  );
}

interface Invite {
  status: "active" | "expired" | "revoked";
  code: string | null;
  expiresAt: string | null;
}

function InviteDialog({ batch, tuitionId, onClose }: { batch: Batch | null; tuitionId: string; onClose: () => void }) {
  return (
    <Dialog open={!!batch} title={batch ? `Joining code for ${batch.name}` : "Joining code"} onClose={onClose} footer={<Button onClick={onClose}>Done</Button>}>
      {batch ? <CodePanel path={`/api/tuition/batches/${batch.id}/invite`} tuitionId={tuitionId} who="students" /> : null}
    </Dialog>
  );
}

/** A joining code (a batch's, or the teacher code) with regenerate, extend and turn-off. */
export function CodePanel({ path, tuitionId, who }: { path: string; tuitionId: string; who: "students" | "teachers" }) {
  const { data, error, loading, reload } = useAdminData<{ invite: Invite }>(path, tuitionId);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const invite = data?.invite;

  const act = async (action: "regenerate" | "extend" | "revoke") => {
    setBusy(action);
    setActionError(null);
    try {
      await adminFetch(path, { method: "POST", body: { action }, tuitionId });
      setCopied(false);
      reload();
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  if (loading && !data) return <Loading />;
  if (!invite) return <ErrorNote message={error ?? "Couldn't load the code."} onRetry={reload} />;
  const live = invite.status === "active" && invite.code;
  return (
    <div className="space-y-4">
      <div className="rounded-lg bg-omr-paper px-4 py-4 text-center">
        {live ? (
          <>
            <p className="font-mono text-[26px] font-bold tracking-[0.12em]">{invite.code}</p>
            <p className="mt-1 text-sm text-omr-lead">{invite.expiresAt ? `Works until ${formatDate(invite.expiresAt)}` : "Never expires"}</p>
          </>
        ) : (
          <p className="text-[15px] text-omr-lead">
            {invite.status === "revoked" ? "Joining with a code is turned off." : invite.status === "expired" ? "The code has expired." : "The code can't be shown any more. Make a new one."}
          </p>
        )}
      </div>
      <p className="text-sm text-omr-lead">
        {who === "students" ? "Registered students enter this code in the app to ask to join this batch." : "Registered teachers enter this code in the app to ask to join the tuition."} Every request still needs approval under Requests.
      </p>
      <ErrorNote message={actionError} />
      <div className="flex flex-wrap gap-2">
        {live ? (
          <Button
            variant="secondary"
            onClick={async () => {
              await navigator.clipboard?.writeText(invite.code!).catch(() => {});
              setCopied(true);
            }}
          >
            {copied ? "Copied" : "Copy code"}
          </Button>
        ) : null}
        <Button variant="secondary" busy={busy === "regenerate"} onClick={() => act("regenerate")}>{live ? "Make a new code" : "Make a code"}</Button>
        {live ? <Button variant="secondary" busy={busy === "extend"} onClick={() => act("extend")}>Extend 180 days</Button> : null}
        {invite.status !== "revoked" ? <Button variant="danger" busy={busy === "revoke"} onClick={() => act("revoke")}>Turn off joining</Button> : null}
      </div>
    </div>
  );
}
