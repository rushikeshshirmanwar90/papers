"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Checkboxes, ConfirmDialog, Dialog, ErrorNote, Field, Panel, ResetPasswordDialog, Select, TextArea, adminFetch, formatDate, timeAgo } from "../../../ui";
import { CodePanel } from "./batches";
import { PlanPanel } from "./plan-panel";
import { PROGRAM_LABEL, errorText, type ProgramKey } from "./shared";

export interface TuitionInfo {
  id: string;
  name: string;
  address: string;
  phone: string;
  email: string;
  active: boolean;
  city: string;
  state: string;
  pincode: string;
  website: string;
  gstin: string;
  programs: ProgramKey[];
  expectedStudents: string | null;
  expectedTeachers: string | null;
  source: string | null;
  notes: string;
  createdAt: string;
}

export interface OwnerLogin {
  userId: string;
  name: string;
  email: string;
  phone: string;
  lastLoginAt: string | null;
  deletionRequestedAt?: string | null;
  /** false until the owner sets their password in the app. */
  setUp: boolean;
  welcomeEmail: { status: "pending_send" | "sent" | "send_failed" | null; sentAt: string | null } | null;
}

const SOURCE: Record<string, string> = { referral: "Referral", visit: "Our visit", ads: "Ads", social: "Social media", other: "Other" };

export function SettingsTab({ tuition, login, people, onChanged }: { tuition: TuitionInfo; login: OwnerLogin | null; people: { teachers: number; students: number }; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [turningOff, setTurningOff] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [welcomeNote, setWelcomeNote] = useState<string | null>(null);

  const resendWelcome = async () => {
    setBusy(true);
    setError(null);
    setWelcomeNote(null);
    try {
      const { welcome } = await adminFetch<{ welcome: { emailStatus: string; emailError: string | null } }>(`/api/admin/tuitions/${tuition.id}/welcome`, { method: "POST" });
      if (welcome.emailStatus === "failed") setError(`The welcome email couldn't be sent: ${welcome.emailError ?? "mail error"}`);
      else setWelcomeNote(`Welcome email ${welcome.emailStatus === "queued" ? "is on its way" : "sent"} to ${login?.email}.`);
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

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
      <PlanPanel tuitionId={tuition.id} tuitionName={tuition.name} onChanged={onChanged} />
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
            <dd>{[tuition.address, tuition.city, tuition.state, tuition.pincode].filter(Boolean).join(", ") || "Not set"}</dd>
            {tuition.website ? (
              <>
                <dt className="text-omr-lead">Website</dt>
                <dd>{tuition.website}</dd>
              </>
            ) : null}
            <dt className="text-omr-lead">GSTIN</dt>
            <dd>{tuition.gstin || "Not set"}</dd>
            <dt className="text-omr-lead">Teaches</dt>
            <dd>{tuition.programs.length ? tuition.programs.map((p) => PROGRAM_LABEL[p] ?? p).join(", ") : "Not set"}</dd>
            <dt className="text-omr-lead">Size</dt>
            <dd>
              {tuition.expectedStudents || tuition.expectedTeachers
                ? [tuition.expectedStudents ? `${tuition.expectedStudents} students` : null, tuition.expectedTeachers ? `${tuition.expectedTeachers} teachers` : null].filter(Boolean).join(", ")
                : "Not known"}
            </dd>
            <dt className="text-omr-lead">Found us by</dt>
            <dd>{tuition.source ? SOURCE[tuition.source] ?? tuition.source : "Not known"}</dd>
            {tuition.notes ? (
              <>
                <dt className="text-omr-lead">Notes</dt>
                <dd className="whitespace-pre-line">{tuition.notes}</dd>
              </>
            ) : null}
          </dl>
        </Panel>
        <Panel title="Owner's login">
          <dl className="grid grid-cols-[auto,1fr] gap-x-6 gap-y-2 px-5 py-4 text-[15px]">
            <dt className="text-omr-lead">Admin name</dt>
            <dd className="font-medium">{login?.name ?? "No login"}</dd>
            <dt className="text-omr-lead">Login email</dt>
            <dd className="font-medium">{login?.email ?? "No login"}</dd>
            {login?.phone ? (
              <>
                <dt className="text-omr-lead">Mobile</dt>
                <dd>{login.phone}</dd>
              </>
            ) : null}
            <dt className="text-omr-lead">Account</dt>
            <dd>
              {!login ? (
                "No login"
              ) : login.setUp ? (
                "Set up"
              ) : (
                <span className="inline-flex flex-wrap items-center gap-2">
                  <Badge tone={login.welcomeEmail?.status === "send_failed" ? "fail" : "plain"}>Not set up yet</Badge>
                  <span className="text-sm text-omr-lead">
                    {login.welcomeEmail?.status === "send_failed"
                      ? "The welcome email couldn't be sent."
                      : login.welcomeEmail?.status === "pending_send"
                        ? "Welcome email on its way."
                        : login.welcomeEmail?.sentAt
                          ? `Welcome email sent ${timeAgo(login.welcomeEmail.sentAt)}.`
                          : "No welcome email sent."}
                  </span>
                </span>
              )}
            </dd>
            <dt className="text-omr-lead">Last login</dt>
            <dd>{timeAgo(login?.lastLoginAt)}</dd>
          </dl>
          {welcomeNote ? <p className="mx-5 mb-3 rounded-lg bg-omr-paper px-3 py-2 text-sm">{welcomeNote}</p> : null}
          {login ? (
            <div className="flex flex-wrap gap-4 border-t border-omr-rule px-5 py-3">
              {!login.setUp ? <Button variant="quiet" onClick={resendWelcome} busy={busy}>Resend welcome email</Button> : null}
              <Button variant="quiet" onClick={() => setResetting(true)}>{login.setUp ? "Reset the owner's password" : "Set a password for them instead"}</Button>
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

      <Panel title={tuition.active ? "Suspend this tuition" : "This tuition is suspended"}>
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <p className="max-w-xl text-[15px] text-omr-lead">
            {tuition.active
              ? "Its owner, teachers and students are logged out and can't log in until you lift the suspension, whatever its plan says. Nothing is deleted, and the plan's dates don't change."
              : "Nobody in it can log in, whatever its plan says. Lift the suspension to let them in again; all their data is still here."}
          </p>
          {tuition.active ? (
            <Button variant="danger" onClick={() => setTurningOff(true)}>Suspend tuition</Button>
          ) : (
            <Button onClick={turnOn} busy={busy}>Lift suspension</Button>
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
      <EditTuitionDialog open={editing} onClose={() => setEditing(false)} tuition={tuition} login={login} onSaved={onChanged} />
      <ResetPasswordDialog open={resetting} name={login?.name ?? tuition.name} email={login?.email ?? ""} endpoint={`/api/admin/tuitions/${tuition.id}/password`} onClose={() => setResetting(false)} />
      <ConfirmDialog
        open={turningOff}
        title={`Suspend ${tuition.name}?`}
        confirmLabel="Suspend tuition"
        onClose={() => setTurningOff(false)}
        onConfirm={async () => {
          await adminFetch(`/api/admin/tuitions/${tuition.id}`, { method: "PATCH", body: { active: false } });
          onChanged();
        }}
      >
        <p>
          Its owner, {people.teachers} teacher{people.teachers === 1 ? "" : "s"} and {people.students} student{people.students === 1 ? "" : "s"} are logged out and can&apos;t log in until you lift the suspension. Their data stays.
        </p>
      </ConfirmDialog>
    </>
  );
}

function EditTuitionDialog({ open, onClose, tuition, login, onSaved }: { open: boolean; onClose: () => void; tuition: TuitionInfo; login: OwnerLogin | null; onSaved: () => void }) {
  const adminName = login?.name ?? null;
  const initial = () => ({
    name: tuition.name,
    adminName: adminName ?? "",
    ownerPhone: login?.phone ?? "",
    address: tuition.address,
    city: tuition.city,
    state: tuition.state,
    pincode: tuition.pincode,
    phone: tuition.phone,
    email: tuition.email,
    website: tuition.website,
    gstin: tuition.gstin,
    programs: tuition.programs,
    expectedStudents: tuition.expectedStudents ?? "",
    expectedTeachers: tuition.expectedTeachers ?? "",
    source: tuition.source ?? "",
    notes: tuition.notes,
  });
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
      const { adminName: name, ownerPhone, ...rest } = form;
      await adminFetch(`/api/admin/tuitions/${tuition.id}`, { method: "PATCH", body: adminName !== null ? { ...rest, adminName: name, ownerPhone } : rest });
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
      wide
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} busy={busy}>Save changes</Button>
        </>
      }
    >
      <Field label="Tuition name" value={form.name} onChange={set("name")} required />
      {adminName !== null ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Admin name" value={form.adminName} onChange={set("adminName")} required />
          <Field label="Owner's mobile" value={form.ownerPhone} onChange={set("ownerPhone")} type="tel" />
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Phone" value={form.phone} onChange={set("phone")} type="tel" />
        <Field label="Contact email" value={form.email} onChange={set("email")} type="email" hint="Shown to its teachers and students. The login email doesn't change." />
      </div>
      <Field label="Address" value={form.address} onChange={set("address")} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="City" value={form.city} onChange={set("city")} />
        <Field label="State" value={form.state} onChange={set("state")} />
        <Field label="PIN code" value={form.pincode} onChange={set("pincode")} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Website" value={form.website} onChange={set("website")} />
        <Field label="GSTIN" value={form.gstin} onChange={set("gstin")} />
      </div>
      <Checkboxes
        label="What it teaches"
        options={(Object.keys(PROGRAM_LABEL) as ProgramKey[]).map((p) => ({ value: p, label: PROGRAM_LABEL[p] }))}
        value={form.programs}
        onChange={(programs) => setForm((f) => ({ ...f, programs }))}
      />
      <div className="grid gap-3 sm:grid-cols-3">
        <Select label="Students" value={form.expectedStudents} onChange={set("expectedStudents")} options={[{ value: "", label: "Not known" }, ...["1-50", "51-200", "201-500", "500+"].map((v) => ({ value: v, label: v }))]} />
        <Select label="Teachers" value={form.expectedTeachers} onChange={set("expectedTeachers")} options={[{ value: "", label: "Not known" }, ...["1-5", "6-20", "20+"].map((v) => ({ value: v, label: v }))]} />
        <Select label="How they found us" value={form.source} onChange={set("source")} options={[{ value: "", label: "Not known" }, ...Object.entries(SOURCE).map(([value, label]) => ({ value, label }))]} />
      </div>
      <TextArea label="Notes" value={form.notes} onChange={set("notes")} rows={3} hint="Only the admin console shows these." />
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
