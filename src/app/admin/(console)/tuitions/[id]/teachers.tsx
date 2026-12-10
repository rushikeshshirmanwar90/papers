"use client";

import Link from "next/link";
import { useState } from "react";
import {
  Button,
  Checkboxes,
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
  Status,
  Table,
  Td,
  adminFetch,
  generatePassword,
  timeAgo,
  useAdminData,
} from "../../../ui";
import { ALL_SUBJECTS, errorText, type Subject, type Teacher } from "./shared";

export function TeachersTab({ tuitionId, tuitionName, onChanged }: { tuitionId: string; tuitionName: string; onChanged: () => void }) {
  const { data, error, loading, reload } = useAdminData<{ teachers: Teacher[] }>("/api/tuition/teachers", tuitionId);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Teacher | null>(null);
  const [resetting, setResetting] = useState<Teacher | null>(null);
  const [removing, setRemoving] = useState<Teacher | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const q = search.trim().toLowerCase();
  const list = (data?.teachers ?? []).filter((t) => !q || t.name.toLowerCase().includes(q) || t.email.toLowerCase().includes(q));
  const changed = () => {
    reload();
    onChanged();
  };

  const setActive = async (t: Teacher) => {
    setActionError(null);
    try {
      await adminFetch(`/api/tuition/teachers/${t.id}`, { method: "PATCH", body: { active: !t.active }, tuitionId });
      changed();
    } catch (e) {
      setActionError(errorText(e));
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchBox value={search} onChange={setSearch} placeholder="Search name or email" label="Search teachers" />
        <div className="flex flex-wrap gap-2">
          <DownloadButton href={`/api/admin/users/export?role=teacher&tuitionId=${tuitionId}`} label="Download CSV" />
          <Button onClick={() => setAdding(true)}>Add a teacher</Button>
        </div>
      </div>
      <ErrorNote message={error ?? actionError} onRetry={error ? reload : undefined} />
      <Panel>
        {loading && !data ? (
          <Loading />
        ) : (
          <Table
            head={["Teacher", "Phone", "Subjects", "Teaches", "Status", "Last login", ""]}
            empty={list.length ? null : <Empty title={q ? `No teacher matches "${search.trim()}"` : "No teachers yet"}>{q ? "Try their email." : "Add one, or share the teacher joining code from Settings."}</Empty>}
          >
            {list.map((t) => (
              <tr key={t.id} className="hover:bg-omr-paper/60">
                <Td>
                  <Link href={`/admin/people/${t.id}`} className="font-semibold hover:text-omr-pink">
                    {t.name}
                  </Link>
                  <p className="text-xs text-omr-lead">{t.email}</p>
                </Td>
                <Td className="whitespace-nowrap">
                  <PhoneLinks phone={t.phone} />
                </Td>
                <Td>{t.subjects.join(", ") || <span className="text-omr-lead">None</span>}</Td>
                <Td className="text-omr-lead">{t.batches.length ? t.batches.map((b) => `${b.name} (${b.subject})`).join(", ") : "No batches"}</Td>
                <Td>
                  <Status active={t.active} />
                </Td>
                <Td className="whitespace-nowrap text-omr-lead">{timeAgo(t.lastLoginAt)}</Td>
                <Td>
                  <RowActions>
                    <Button variant="quiet" onClick={() => setEditing(t)}>Edit</Button>
                    <Button variant="quiet" onClick={() => setResetting(t)}>Reset password</Button>
                    <Button variant="quiet" onClick={() => setActive(t)}>{t.active ? "Turn login off" : "Turn login on"}</Button>
                    <Button variant="quiet" onClick={() => setRemoving(t)}>Remove</Button>
                  </RowActions>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>

      <TeacherDialog open={adding} onClose={() => setAdding(false)} tuitionId={tuitionId} tuitionName={tuitionName} onSaved={changed} />
      <TeacherDialog open={!!editing} teacher={editing} onClose={() => setEditing(null)} tuitionId={tuitionId} tuitionName={tuitionName} onSaved={changed} />
      <ResetPasswordDialog
        open={!!resetting}
        name={resetting?.name ?? ""}
        email={resetting?.email ?? ""}
        endpoint={resetting ? `/api/admin/users/${resetting.id}/password` : ""}
        onClose={() => setResetting(null)}
      />
      <ConfirmDialog
        open={!!removing}
        title={`Remove ${removing?.name ?? ""} from ${tuitionName}?`}
        confirmLabel="Remove teacher"
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          await adminFetch(`/api/tuition/teachers/${removing!.id}`, { method: "DELETE", tuitionId });
          changed();
        }}
      >
        <p>
          They leave this tuition and every batch they teach{removing?.batches.length ? ` (${removing.batches.length})` : ""}. Their scheduled classes stay without a teacher, and tests they set stay for
          students&apos; results. Their account stays.
        </p>
      </ConfirmDialog>
    </>
  );
}

function TeacherDialog({ open, teacher, onClose, tuitionId, tuitionName, onSaved }: { open: boolean; teacher?: Teacher | null; onClose: () => void; tuitionId: string; tuitionName: string; onSaved: () => void }) {
  const editing = !!teacher;
  const [form, setForm] = useState({ name: "", email: "", phone: "", password: "" });
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);

  const [openedFor, setOpenedFor] = useState(false);
  if (open !== openedFor) {
    setOpenedFor(open);
    if (open) {
      setForm(teacher ? { name: teacher.name, email: teacher.email, phone: teacher.phone, password: "" } : { name: "", email: "", phone: "", password: generatePassword() });
      setSubjects(teacher?.subjects ?? []);
      setError(null);
      setCreated(null);
    }
  }
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const save = async () => {
    if (!form.name.trim() || !form.email.trim()) return setError("Enter the teacher's name and email.");
    if (!editing && form.password.length < 8) return setError("The password needs at least 8 characters.");
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        await adminFetch(`/api/tuition/teachers/${teacher!.id}`, { method: "PATCH", body: { name: form.name, email: form.email, phone: form.phone, subjects }, tuitionId });
        onSaved();
        onClose();
      } else {
        await adminFetch("/api/tuition/teachers", { method: "POST", body: { ...form, subjects }, tuitionId });
        setCreated({ email: form.email.trim().toLowerCase(), password: form.password });
        onSaved();
      }
    } catch (e) {
      setError(errorText(e, "Couldn't save the teacher."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={created ? "Teacher added" : editing ? `Edit ${teacher!.name}` : "Add a teacher"}
      onClose={onClose}
      footer={
        created ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button onClick={save} busy={busy}>{editing ? "Save changes" : "Add teacher"}</Button>
          </>
        )
      }
    >
      {created ? (
        <div className="space-y-3 text-[15px]">
          <p>They can log in to the app now. Send them these details; the password is only shown here. Assign them to batches from the Batches tab.</p>
          <Credentials email={created.email} password={created.password} title={`PCMB teacher login for ${tuitionName}`} />
        </div>
      ) : (
        <>
          <Field label="Name" value={form.name} onChange={set("name")} required />
          <Field label="Email" value={form.email} onChange={set("email")} type="email" hint="They log in with this." required />
          <Field label="Phone" value={form.phone} onChange={set("phone")} type="tel" />
          <Checkboxes<Subject> label="Subjects" options={ALL_SUBJECTS.map((s) => ({ value: s, label: s }))} value={subjects} onChange={setSubjects} hint="Their profile. Which batches they teach is set on each batch." />
          {!editing ? (
            <Field
              label="Starting password"
              value={form.password}
              onChange={set("password")}
              autoComplete="off"
              hint="At least 8 characters. They can change it in the app."
              action={<Button variant="secondary" onClick={() => set("password")(generatePassword())}>Generate</Button>}
            />
          ) : null}
          <ErrorNote message={error} />
        </>
      )}
    </Dialog>
  );
}
