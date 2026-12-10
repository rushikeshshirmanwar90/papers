"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, ConfirmDialog, Dialog, ErrorNote, Field, Panel, ResetPasswordDialog, adminFetch, formatDate, timeAgo } from "../../../ui";
import { CodePanel } from "./batches";
import { errorText } from "./shared";

export interface TuitionInfo {
  id: string;
  name: string;
  address: string;
  phone: string;
  email: string;
  active: boolean;
  createdAt: string;
}

export interface OwnerLogin {
  userId: string;
  name: string;
  email: string;
  lastLoginAt: string | null;
  deletionRequestedAt?: string | null;
}

export function SettingsTab({ tuition, login, people, onChanged }: { tuition: TuitionInfo; login: OwnerLogin | null; people: { teachers: number; students: number }; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [turningOff, setTurningOff] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      await adminFetch(`/api/admin/tuitions/${tuition.id}`, { method: "PATCH", body: { active: true } });
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ErrorNote message={error} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Details" actions={<Button variant="quiet" onClick={() => setEditing(true)}>Edit</Button>}>
          <dl className="grid grid-cols-[auto,1fr] gap-x-6 gap-y-2 px-5 py-4 text-[15px]">
            <dt className="text-omr-lead">Name</dt>
            <dd className="font-medium">{tuition.name}</dd>
            <dt className="text-omr-lead">Phone</dt>
            <dd>{tuition.phone || "Not set"}</dd>
            <dt className="text-omr-lead">Contact email</dt>
            <dd>{tuition.email || "Not set"}</dd>
            <dt className="text-omr-lead">Address</dt>
            <dd>{tuition.address || "Not set"}</dd>
          </dl>
        </Panel>
        <Panel title="Owner's login">
          <dl className="grid grid-cols-[auto,1fr] gap-x-6 gap-y-2 px-5 py-4 text-[15px]">
            <dt className="text-omr-lead">Admin name</dt>
            <dd className="font-medium">{login?.name ?? "No login"}</dd>
            <dt className="text-omr-lead">Login email</dt>
            <dd className="font-medium">{login?.email ?? "No login"}</dd>
            <dt className="text-omr-lead">Last login</dt>
            <dd>{timeAgo(login?.lastLoginAt)}</dd>
          </dl>
          {login ? (
            <div className="border-t border-omr-rule px-5 py-3">
              <Button variant="quiet" onClick={() => setResetting(true)}>Reset the owner&apos;s password</Button>
            </div>
          ) : null}
        </Panel>
      </div>

      {login ? (
        <Panel title="Teacher joining code" description="Teachers who registered in the app use it to ask to join this tuition.">
          <div className="px-5 py-4">
            <CodePanel path="/api/tuition/teacher-invite" tuitionId={tuition.id} who="teachers" />
          </div>
        </Panel>
      ) : null}

      <Panel title={tuition.active ? "Turn off this tuition" : "This tuition is turned off"}>
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <p className="max-w-xl text-[15px] text-omr-lead">
            {tuition.active
              ? "Its owner, teachers and students are logged out and can't log in until you turn it back on. Nothing is deleted."
              : "Nobody in it can log in. Turn it back on to let them in again; all their data is still here."}
          </p>
          {tuition.active ? (
            <Button variant="danger" onClick={() => setTurningOff(true)}>Turn off tuition</Button>
          ) : (
            <Button onClick={turnOn} busy={busy}>Turn tuition back on</Button>
          )}
        </div>
      </Panel>

      <Panel title="Delete this tuition permanently">
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="max-w-xl space-y-2 text-[15px]">
            {login?.deletionRequestedAt ? (
              <p className="rounded-lg border border-omr-fail/25 bg-omr-fail-soft px-3 py-2 text-omr-fail">
                The owner asked in the app to delete this account on {formatDate(login.deletionRequestedAt)}. Complete it within 7 days (App Store rule), then email {login.email} that it&apos;s done.
              </p>
            ) : null}
            <p className="text-omr-lead">
              Deletes the owner&apos;s login, batches, timetable, tests and results, announcements and logo for good. Teachers and students keep their own accounts but leave the tuition.
            </p>
          </div>
          <Button variant="danger" onClick={() => setDeleting(true)}>Delete tuition</Button>
        </div>
      </Panel>

      <DeleteTuitionDialog open={deleting} tuition={tuition} people={people} onClose={() => setDeleting(false)} />
      <EditTuitionDialog open={editing} onClose={() => setEditing(false)} tuition={tuition} adminName={login?.name ?? null} onSaved={onChanged} />
      <ResetPasswordDialog open={resetting} name={login?.name ?? tuition.name} email={login?.email ?? ""} endpoint={`/api/admin/tuitions/${tuition.id}/password`} onClose={() => setResetting(false)} />
      <ConfirmDialog
        open={turningOff}
        title={`Turn off ${tuition.name}?`}
        confirmLabel="Turn off tuition"
        onClose={() => setTurningOff(false)}
        onConfirm={async () => {
          await adminFetch(`/api/admin/tuitions/${tuition.id}`, { method: "PATCH", body: { active: false } });
          onChanged();
        }}
      >
        <p>
          Its owner, {people.teachers} teacher{people.teachers === 1 ? "" : "s"} and {people.students} student{people.students === 1 ? "" : "s"} are logged out and can&apos;t log in until you turn it back on. Their data stays.
        </p>
      </ConfirmDialog>
    </>
  );
}

function EditTuitionDialog({ open, onClose, tuition, adminName, onSaved }: { open: boolean; onClose: () => void; tuition: TuitionInfo; adminName: string | null; onSaved: () => void }) {
  const initial = () => ({ name: tuition.name, adminName: adminName ?? "", address: tuition.address, phone: tuition.phone, email: tuition.email });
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
    if (!form.name.trim()) return setError("Enter the tuition's name.");
    if (adminName !== null && !form.adminName.trim()) return setError("Enter the admin's name.");
    setBusy(true);
    setError(null);
    try {
      const { adminName: name, ...rest } = form;
      await adminFetch(`/api/admin/tuitions/${tuition.id}`, { method: "PATCH", body: adminName !== null ? { ...rest, adminName: name } : rest });
      onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e, "Couldn't save."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="Edit details"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} busy={busy}>Save changes</Button>
        </>
      }
    >
      <Field label="Tuition name" value={form.name} onChange={set("name")} required />
      {adminName !== null ? <Field label="Admin name" value={form.adminName} onChange={set("adminName")} required /> : null}
      <Field label="Address" value={form.address} onChange={set("address")} />
      <Field label="Phone" value={form.phone} onChange={set("phone")} type="tel" />
      <Field label="Contact email" value={form.email} onChange={set("email")} type="email" hint="Shown to its teachers and students. The login email doesn't change." />
      <ErrorNote message={error} />
    </Dialog>
  );
}

function DeleteTuitionDialog({ open, tuition, people, onClose }: { open: boolean; tuition: TuitionInfo; people: { teachers: number; students: number }; onClose: () => void }) {
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openedFor, setOpenedFor] = useState(false);
  if (open !== openedFor) {
    setOpenedFor(open);
    if (open) {
      setTyped("");
      setError(null);
    }
  }
  const matches = typed.trim().toLowerCase() === tuition.name.trim().toLowerCase();

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await adminFetch(`/api/admin/tuitions/${tuition.id}`, { method: "DELETE", body: { confirmName: typed } });
      router.replace("/admin/tuitions");
    } catch (e) {
      setError(errorText(e, "Couldn't delete the tuition."));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={`Delete ${tuition.name} permanently?`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" onClick={go} busy={busy} disabled={!matches}>Delete for good</Button>
        </>
      }
    >
      <p className="text-[15px]">
        This can&apos;t be undone. The owner&apos;s login and all of the tuition&apos;s batches, tests, results and announcements are deleted. Its {people.teachers} teacher{people.teachers === 1 ? "" : "s"} and{" "}
        {people.students} student{people.students === 1 ? "" : "s"} keep their accounts but leave the tuition, and their practice and streaks here are deleted.
      </p>
      <Field label={`Type "${tuition.name}" to confirm`} value={typed} onChange={setTyped} autoComplete="off" />
      <ErrorNote message={error} />
    </Dialog>
  );
}
