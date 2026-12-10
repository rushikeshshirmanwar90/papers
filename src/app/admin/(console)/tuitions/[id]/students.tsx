"use client";

import Link from "next/link";
import { useState } from "react";
import {
  Badge,
  Button,
  ConfirmDialog,
  Credentials,
  Dialog,
  DownloadButton,
  Empty,
  ErrorNote,
  Field,
  Loading,
  Panel,
  PhoneLinks,
  ResetPasswordDialog,
  RowActions,
  SearchBox,
  Select,
  Status,
  Table,
  Td,
  adminFetch,
  generatePassword,
  timeAgo,
  useAdminData,
  useDebounced,
} from "../../../ui";
import { OFFERED, PROGRAM_LABEL, errorText, fits, programLabel, type Batch, type ProgramKey, type Student } from "./shared";

type StatusFilter = "all" | "active" | "invited";

export function StudentsTab({ tuitionId, tuitionName, onChanged }: { tuitionId: string; tuitionName: string; onChanged: () => void }) {
  const [search, setSearch] = useState("");
  const query = useDebounced(search);
  const [batchFilter, setBatchFilter] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Student | null>(null);
  const [resetting, setResetting] = useState<Student | null>(null);
  const [removing, setRemoving] = useState<Student | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const qs = new URLSearchParams();
  if (query) qs.set("q", query);
  if (batchFilter !== "all") qs.set("batchId", batchFilter);
  if (status !== "all") qs.set("accountStatus", status);
  const { data, error, loading, reload } = useAdminData<{ students: Student[] }>(`/api/tuition/students${qs.toString() ? `?${qs}` : ""}`, tuitionId);
  const batches = useAdminData<{ batches: Batch[] }>("/api/tuition/batches", tuitionId);
  const list = data?.students ?? [];
  const batchList = batches.data?.batches ?? [];

  const changed = () => {
    reload();
    batches.reload();
    onChanged();
  };

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setActionError(null);
    setNote(null);
    try {
      await fn();
      if (done) setNote(done);
      changed();
    } catch (e) {
      setActionError(errorText(e));
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-1 flex-wrap items-center gap-3">
          <SearchBox value={search} onChange={setSearch} placeholder="Search name or email" label="Search students" />
          <div className="w-52">
            <Select
              label="Batch"
              hideLabel
              value={batchFilter}
              onChange={setBatchFilter}
              options={[{ value: "all", label: "All batches" }, { value: "none", label: "No batch" }, ...batchList.map((b) => ({ value: b.id, label: b.name }))]}
            />
          </div>
          <div className="w-44">
            <Select<StatusFilter>
              label="Account"
              hideLabel
              value={status}
              onChange={setStatus}
              options={[
                { value: "all", label: "Any account" },
                { value: "active", label: "Activated" },
                { value: "invited", label: "Not activated" },
              ]}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <DownloadButton
            href={`/api/admin/users/export?role=student&tuitionId=${tuitionId}${batchFilter !== "all" ? `&batchId=${batchFilter}` : ""}${status === "invited" ? "&status=invited" : ""}`}
            label="Download CSV"
          />
          <Button onClick={() => setAdding(true)}>Add a student</Button>
        </div>
      </div>
      <ErrorNote message={error ?? actionError} onRetry={error ? reload : undefined} />
      {note ? <p role="status" className="rounded-lg border border-omr-rule bg-omr-sheet px-4 py-2.5 text-sm">{note}</p> : null}
      <Panel>
        {loading && !data ? (
          <Loading />
        ) : (
          <Table
            head={["Student", "Phone", "Parent's phone", "Batch", "Status", "Last login", ""]}
            empty={list.length ? null : <Empty title={query ? `No student matches "${query}"` : "No students here"}>{query ? "Try their email." : "Add one, or share a batch's joining code."}</Empty>}
          >
            {list.map((s) => (
              <tr key={s.id} className="hover:bg-omr-paper/60">
                <Td>
                  <Link href={`/admin/people/${s.id}`} className="font-semibold hover:text-omr-pink">
                    {s.name}
                  </Link>
                  <p className="text-xs text-omr-lead">{s.email}</p>
                </Td>
                <Td className="whitespace-nowrap">
                  <PhoneLinks phone={s.phone} />
                </Td>
                <Td className="whitespace-nowrap">
                  <PhoneLinks phone={s.parentPhone} />
                </Td>
                <Td>
                  {s.batch?.name ?? <span className="text-omr-lead">No batch</span>}
                  <p className="whitespace-nowrap text-xs text-omr-lead">
                    {programLabel(s.program)}
                    {s.standard ? `, ${s.standard}` : ""}
                  </p>
                </Td>
                <Td>
                  <div className="flex flex-col items-start gap-1">
                    <Status active={s.active} />
                    {s.accountStatus === "invited" ? <Badge tone={s.invitationStatus === "send_failed" ? "fail" : "pink"}>{s.invitationStatus === "send_failed" ? "Invite email failed" : "Not activated"}</Badge> : null}
                  </div>
                </Td>
                <Td className="whitespace-nowrap text-omr-lead">{timeAgo(s.lastLoginAt)}</Td>
                <Td>
                  <RowActions>
                    <Button variant="quiet" onClick={() => setEditing(s)}>Edit</Button>
                    <Button variant="quiet" onClick={() => setResetting(s)}>Reset password</Button>
                    {s.accountStatus === "invited" ? (
                      <Button
                        variant="quiet"
                        onClick={() =>
                          run(
                            () => adminFetch<{ emailSent: boolean }>(`/api/tuition/students/${s.id}/resend-invitation`, { method: "POST", tuitionId }),
                            `A new invitation with a fresh password went to ${s.email}.`
                          )
                        }
                      >
                        Resend invite
                      </Button>
                    ) : null}
                    <Button variant="quiet" onClick={() => run(() => adminFetch(`/api/tuition/students/${s.id}`, { method: "PATCH", body: { active: !s.active }, tuitionId }))}>
                      {s.active ? "Turn login off" : "Turn login on"}
                    </Button>
                    <Button variant="quiet" onClick={() => setRemoving(s)}>Remove</Button>
                  </RowActions>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
      {list.length === 500 ? <p className="text-sm text-omr-lead">Showing the first 500. Search or pick a batch to narrow it down.</p> : null}

      <StudentDialog open={adding} onClose={() => setAdding(false)} tuitionId={tuitionId} tuitionName={tuitionName} batches={batchList} onSaved={changed} />
      <StudentDialog open={!!editing} student={editing} onClose={() => setEditing(null)} tuitionId={tuitionId} tuitionName={tuitionName} batches={batchList} onSaved={changed} />
      <ResetPasswordDialog
        open={!!resetting}
        name={resetting?.name ?? ""}
        email={resetting?.email ?? ""}
        endpoint={resetting ? `/api/admin/users/${resetting.id}/password` : ""}
        onClose={() => {
          setResetting(null);
          reload();
        }}
      />
      <ConfirmDialog
        open={!!removing}
        title={`Remove ${removing?.name ?? ""} from ${tuitionName}?`}
        confirmLabel="Remove student"
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          await adminFetch(`/api/tuition/students/${removing!.id}`, { method: "DELETE", tuitionId });
          changed();
        }}
      >
        <p>They leave this tuition and their PYQ practice answers are deleted. Their account and past test attempts stay, so they can join another tuition.</p>
      </ConfirmDialog>
    </>
  );
}

const emptyForm = { name: "", email: "", phone: "", parentPhone: "", program: "JEE" as ProgramKey, standard: "11th", batchId: "", enrollmentMethod: "enroll_immediately", password: "" };

/** Adds a student (no `student`) or edits one. */
function StudentDialog({
  open,
  student,
  onClose,
  tuitionId,
  tuitionName,
  batches,
  onSaved,
}: {
  open: boolean;
  student?: Student | null;
  onClose: () => void;
  tuitionId: string;
  tuitionName: string;
  batches: Batch[];
  onSaved: () => void;
}) {
  const editing = !!student;
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string; password: string; emailSent: boolean; enrollment: string } | null>(null);

  const [openedFor, setOpenedFor] = useState(false);
  if (open !== openedFor) {
    setOpenedFor(open);
    if (open) {
      setForm(
        student
          ? { ...emptyForm, name: student.name, email: student.email, phone: student.phone, parentPhone: student.parentPhone, program: student.program ?? "JEE", standard: student.standard ?? "11th", batchId: student.batch?.id ?? "" }
          : { ...emptyForm, password: generatePassword() }
      );
      setError(null);
      setCreated(null);
    }
  }
  const set = (key: keyof typeof emptyForm) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const fitting = batches.filter((b) => fits({ program: form.program, standard: form.standard }, b));
  // Changing the program or class drops a batch that no longer fits it.
  const setFit = (key: "program" | "standard") => (value: string) =>
    setForm((f) => {
      const next = { ...f, [key]: value } as typeof f;
      const batch = batches.find((x) => x.id === f.batchId);
      return batch && !fits({ program: next.program, standard: next.standard }, batch) ? { ...next, batchId: "" } : next;
    });
  const programs: ProgramKey[] = editing && student?.program && !OFFERED.includes(student.program) ? [...OFFERED, student.program] : OFFERED;

  const save = async () => {
    if (!form.name.trim() || !form.email.trim()) return setError("Enter the student's name and email.");
    if (!editing && form.password.length < 8) return setError("The password needs at least 8 characters.");
    setBusy(true);
    setError(null);
    try {
      const common = { name: form.name, email: form.email, phone: form.phone, parentPhone: form.parentPhone, program: form.program, standard: form.standard, batchId: form.batchId || null };
      if (editing) {
        await adminFetch(`/api/tuition/students/${student!.id}`, { method: "PATCH", body: common, tuitionId });
        onSaved();
        onClose();
      } else {
        const result = await adminFetch<{ enrollment: string; emailSent: boolean }>("/api/tuition/students", {
          method: "POST",
          body: { ...common, password: form.password, ...(form.batchId ? { enrollmentMethod: form.enrollmentMethod } : {}) },
          tuitionId,
        });
        setCreated({ email: form.email.trim().toLowerCase(), password: form.password, emailSent: result.emailSent, enrollment: result.enrollment });
        onSaved();
      }
    } catch (e) {
      setError(errorText(e, "Couldn't save the student."));
    } finally {
      setBusy(false);
    }
  };

  const enrollmentText: Record<string, string> = {
    enrolled: "They're enrolled in the batch.",
    approval_pending: "Their place in the batch waits for approval under Requests.",
    batch_pending: "They have no batch yet; assign one under Requests.",
  };

  return (
    <Dialog
      open={open}
      title={created ? "Student added" : editing ? `Edit ${student!.name}` : "Add a student"}
      onClose={onClose}
      footer={
        created ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button onClick={save} busy={busy}>{editing ? "Save changes" : "Add student"}</Button>
          </>
        )
      }
    >
      {created ? (
        <div className="space-y-3 text-[15px]">
          <p>
            {enrollmentText[created.enrollment] ?? ""}{" "}
            {created.emailSent ? "A welcome email with these details went to them." : "The welcome email couldn't be sent, so pass these details on yourself."} They must change the password when they first log in.
          </p>
          <Credentials email={created.email} password={created.password} title={`PCMB login for ${tuitionName}`} />
        </div>
      ) : (
        <>
          <Field label="Name" value={form.name} onChange={set("name")} required />
          <Field label="Email" value={form.email} onChange={set("email")} type="email" hint={editing ? "They log in with this." : "They log in with this; the welcome email goes here."} required />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Phone" value={form.phone} onChange={set("phone")} type="tel" />
            <Field label="Parent's phone" value={form.parentPhone} onChange={set("parentPhone")} type="tel" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Select<ProgramKey> label="Program" value={form.program} onChange={setFit("program")} options={programs.map((p) => ({ value: p, label: PROGRAM_LABEL[p] }))} />
            <Select label="Class" value={form.standard} onChange={setFit("standard")} options={[{ value: "11th", label: "11th" }, { value: "12th", label: "12th" }]} />
          </div>
          <Select
            label="Batch"
            value={form.batchId}
            onChange={set("batchId")}
            options={[{ value: "", label: "No batch yet" }, ...fitting.map((b) => ({ value: b.id, label: b.name }))]}
            hint={fitting.length < batches.length ? "Only batches of this program and class are listed." : undefined}
          />
          {!editing && form.batchId ? (
            <Select
              label="Enrollment"
              value={form.enrollmentMethod}
              onChange={set("enrollmentMethod")}
              options={[
                { value: "enroll_immediately", label: "Enroll in the batch now" },
                { value: "require_approval", label: "Wait for approval under Requests" },
              ]}
            />
          ) : null}
          {!editing ? (
            <Field
              label="Starting password"
              value={form.password}
              onChange={set("password")}
              autoComplete="off"
              hint="At least 8 characters. They change it on first login."
              action={<Button variant="secondary" onClick={() => set("password")(generatePassword())}>Generate</Button>}
            />
          ) : null}
          <ErrorNote message={error} />
        </>
      )}
    </Dialog>
  );
}
