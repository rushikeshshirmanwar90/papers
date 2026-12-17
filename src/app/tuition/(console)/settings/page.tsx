"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { Button, ConfirmDialog, ErrorNote, Field, Loading, PageHeader, Panel, adminFetch, useAdminData } from "../../../admin/ui";
import { CodePanel } from "../../../admin/(console)/tuitions/[id]/batches";
import { errorText } from "../../../admin/(console)/tuitions/[id]/shared";
import { useOwner } from "../owner";

interface Profile {
  name: string;
  address: string;
  phone: string;
  email: string;
}

const Saved = ({ show }: { show: boolean }) => (show ? <span role="status" className="text-sm text-omr-lead">Saved</span> : null);

export default function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" description="Your tuition's details, logo and teacher joining code, and your own login." />
      <div className="grid gap-6 lg:grid-cols-2">
        <TuitionDetails />
        <div className="space-y-6">
          <Panel title="Teacher joining code" description="Teachers who registered in the app enter this code to ask to join. You approve them under Requests.">
            <div className="px-5 py-4">
              <CodePanel path="/api/tuition/teacher-invite" tuitionId="" who="teachers" />
            </div>
          </Panel>
          <Logo />
        </div>
        <Account />
        <Password />
      </div>
    </>
  );
}

function TuitionDetails() {
  const { refresh } = useOwner();
  const { data, error, loading, reload } = useAdminData<{ tuition: Profile }>("/api/tuition/profile");
  const [form, setForm] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  if (data && !form) setForm(data.tuition);
  const set = (k: keyof Profile) => (v: string) => {
    setForm((f) => (f ? { ...f, [k]: v } : f));
    setSaved(false);
  };

  const save = async () => {
    if (!form?.name.trim()) return setSaveError("Give the tuition a name.");
    setBusy(true);
    setSaveError(null);
    try {
      const res = await adminFetch<{ tuition: Profile }>("/api/tuition/profile", { method: "PATCH", body: form });
      setForm(res.tuition);
      setSaved(true);
      refresh();
    } catch (e) {
      setSaveError(errorText(e, "Couldn't save the details."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Tuition details" description="Shown to your students and teachers in the app, and printed on papers.">
      <div className="space-y-4 px-5 py-4">
        {loading && !data ? (
          <Loading />
        ) : !form ? (
          <ErrorNote message={error ?? "Couldn't load the details."} onRetry={reload} />
        ) : (
          <>
            <Field label="Tuition name" value={form.name} onChange={set("name")} required />
            <Field label="Address" value={form.address} onChange={set("address")} placeholder="Branch address" />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Phone" type="tel" value={form.phone} onChange={set("phone")} />
              <Field label="Contact email" type="email" value={form.email} onChange={set("email")} />
            </div>
            <ErrorNote message={saveError} />
            <div className="flex items-center gap-3">
              <Button onClick={save} busy={busy}>Save details</Button>
              <Saved show={saved} />
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}

interface LogoInfo {
  dataUri: string;
  width: number;
  height: number;
}

/** The file as base64, without the "data:…;base64," prefix. */
const base64Of = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Couldn't read that file."));
    reader.readAsDataURL(file);
  });

function Logo() {
  const { data, error, loading, reload } = useAdminData<{ logo: LogoInfo | null }>("/api/tuition/logo");
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.type !== "image/png" && file.type !== "image/jpeg") return setActionError("Choose a PNG or JPEG image.");
    if (file.size > 600 * 1024) return setActionError("The logo is too large. Use an image under 600 KB.");
    setBusy(true);
    setActionError(null);
    try {
      await adminFetch("/api/tuition/logo", { method: "PUT", body: { contentType: file.type, data: await base64Of(file) } });
      reload();
    } catch (err) {
      setActionError(errorText(err, "Couldn't upload the logo."));
    } finally {
      setBusy(false);
    }
  };

  const logo = data?.logo;
  return (
    <Panel title="Logo" description="Printed at the top of the question papers your teachers make.">
      <div className="space-y-4 px-5 py-4">
        {loading && !data ? (
          <Loading />
        ) : error && !data ? (
          <ErrorNote message={error} onRetry={reload} />
        ) : (
          <div className="flex items-center gap-4">
            <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-omr-rule bg-omr-paper">
              {logo ? (
                // A data URI from our own API: next/image adds nothing here.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={logo.dataUri} alt="Your tuition's logo" className="max-h-full max-w-full object-contain" />
              ) : (
                <span className="text-xs text-omr-lead">No logo</span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" busy={busy} onClick={() => input.current?.click()}>{logo ? "Replace logo" : "Upload logo"}</Button>
              {logo ? <Button variant="danger" onClick={() => setRemoving(true)}>Remove</Button> : null}
            </div>
            <input ref={input} type="file" accept="image/png,image/jpeg" className="hidden" onChange={upload} />
          </div>
        )}
        <p className="text-xs text-omr-lead">PNG or JPEG, under 600 KB.</p>
        <ErrorNote message={actionError} />
      </div>
      <ConfirmDialog
        open={removing}
        title="Remove the logo?"
        confirmLabel="Remove logo"
        onClose={() => setRemoving(false)}
        onConfirm={async () => {
          await adminFetch("/api/tuition/logo", { method: "DELETE" });
          reload();
        }}
      >
        <p>New papers will be printed without a logo. You can upload one again any time.</p>
      </ConfirmDialog>
    </Panel>
  );
}

function Account() {
  const { user, refresh } = useOwner();
  const [form, setForm] = useState<{ name: string; phone: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (user && !form) setForm({ name: user.name, phone: user.phone ?? "" });

  const save = async () => {
    if (!form?.name.trim()) return setError("Enter your name.");
    setBusy(true);
    setError(null);
    try {
      await adminFetch("/api/auth/me", { method: "PATCH", body: form });
      setSaved(true);
      refresh();
    } catch (e) {
      setError(errorText(e, "Couldn't save."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Your login" description={user ? `You log in as ${user.email}.` : undefined}>
      <div className="space-y-4 px-5 py-4">
        {!form ? (
          <Loading />
        ) : (
          <>
            <Field label="Your name" value={form.name} onChange={(v) => (setForm({ ...form, name: v }), setSaved(false))} required />
            <Field label="Your phone" type="tel" value={form.phone} onChange={(v) => (setForm({ ...form, phone: v }), setSaved(false))} />
            <ErrorNote message={error} />
            <div className="flex items-center gap-3">
              <Button onClick={save} busy={busy}>Save</Button>
              <Saved show={saved} />
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}

function Password() {
  const { user } = useOwner();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const save = async () => {
    if (!current) return setError("Enter your current password.");
    if (next.length < 8) return setError("The new password needs at least 8 characters.");
    if (next !== again) return setError("The new passwords don't match.");
    if (!user) return;
    setBusy(true);
    setError(null);
    try {
      await adminFetch("/api/auth/change-password", { method: "POST", body: { currentPassword: current, newPassword: next } });
      // Changing it signs out every login, this browser's too: log back in with the new one.
      await adminFetch("/api/tuition/session", { method: "POST", body: { email: user.email, password: next } });
      setCurrent("");
      setNext("");
      setAgain("");
      setDone(true);
    } catch (e) {
      setError(errorText(e, "Couldn't change the password."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Change password" description="You'll be logged out of the app on every phone and need the new password there.">
      <div className="space-y-4 px-5 py-4">
        <Field label="Current password" type="password" value={current} onChange={setCurrent} autoComplete="current-password" />
        <Field label="New password" type="password" value={next} onChange={(v) => (setNext(v), setDone(false))} autoComplete="new-password" hint="At least 8 characters." />
        <Field label="New password again" type="password" value={again} onChange={setAgain} autoComplete="new-password" />
        <ErrorNote message={error} />
        <div className="flex items-center gap-3">
          <Button onClick={save} busy={busy}>Change password</Button>
          {done ? <span role="status" className="text-sm text-omr-lead">Password changed</span> : null}
        </div>
      </div>
    </Panel>
  );
}
