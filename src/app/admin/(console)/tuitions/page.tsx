"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { PlanBadge, PlanFields, PaymentFields, emptyPayment, paymentBody, planBody, planForm, planSummary, type PlanForm, type PlanSettings, type PlanView, type PaymentForm } from "../../plans";
import {
  Badge,
  Button,
  Checkboxes,
  Choice,
  Dialog,
  Empty,
  ErrorNote,
  Field,
  Loading,
  PageHeader,
  Panel,
  PhoneLinks,
  SearchBox,
  Select,
  Table,
  Td,
  TextArea,
  adminFetch,
  formatDate,
  formatNumber,
  useAdminData,
} from "../../ui";
import { PROGRAM_LABEL, type ProgramKey } from "./[id]/shared";

interface TuitionRow {
  id: string;
  name: string;
  address: string;
  city: string;
  state: string;
  phone: string;
  email: string;
  active: boolean;
  loginEmail: string | null;
  adminName: string | null;
  ownerPhone: string;
  setUp: boolean;
  welcomeEmail: "pending_send" | "sent" | "send_failed" | null;
  plan: PlanView;
  teachers: number;
  students: number;
  batches: number;
  createdAt: string;
}

const FILTERS = [
  { value: "all", label: "All" },
  { value: "ending_soon", label: "Ending soon" },
  { value: "grace", label: "In grace" },
  { value: "expired", label: "Expired" },
  { value: "not_set_up", label: "Not set up" },
  { value: "no_plan", label: "No end date" },
  { value: "suspended", label: "Suspended" },
] as const;
type Filter = (typeof FILTERS)[number]["value"];

function TuitionsPage() {
  const params = useSearchParams();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const adding = params.get("new") === "1";

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const qs = new URLSearchParams({ ...(query ? { q: query } : {}), ...(filter !== "all" ? { filter } : {}) }).toString();
  const { data, error, loading, reload } = useAdminData<{ tuitions: TuitionRow[]; counts: Record<Filter, number> }>(`/api/admin/tuitions${qs ? `?${qs}` : ""}`);
  const setAdding = (open: boolean) => router.replace(open ? "/admin/tuitions?new=1" : "/admin/tuitions", { scroll: false });
  const list = data?.tuitions ?? [];

  return (
    <>
      <PageHeader
        title="Tuitions"
        description="Every tuition on Quest, with its plan. Each has one login for its owner, who adds its teachers and students in the app."
        actions={<Button onClick={() => setAdding(true)}>Register a tuition</Button>}
      />
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox value={search} onChange={setSearch} placeholder="Search by tuition name" label="Search tuitions" />
        <div className="overflow-x-auto">
          <Choice<Filter>
            label="Show"
            value={filter}
            onChange={setFilter}
            options={FILTERS.filter((f) => f.value === "all" || f.value === filter || (data?.counts[f.value] ?? 0) > 0).map((f) => ({
              value: f.value,
              label: data && f.value !== "all" ? `${f.label} (${data.counts[f.value] ?? 0})` : f.label,
            }))}
          />
        </div>
      </div>
      <ErrorNote message={error} onRetry={reload} />
      <Panel>
        {loading && !data ? (
          <Loading />
        ) : (
          <Table
            head={["Tuition", "Owner", "Plan", "Teachers", "Students", "Registered"]}
            empty={
              list.length ? null : query ? (
                <Empty title={`No tuition matches "${query}"`}>Check the spelling, or search a shorter part of the name.</Empty>
              ) : filter !== "all" ? (
                <Empty title="No tuition here">None is in this state right now.</Empty>
              ) : (
                <Empty title="No tuitions yet">Register the first one; its owner gets an email to set up their account.</Empty>
              )
            }
          >
            {list.map((t) => (
              <tr key={t.id} className="hover:bg-omr-paper/60">
                <Td>
                  <Link href={`/admin/tuitions/${t.id}`} className="font-semibold hover:text-omr-pink focus-visible:outline focus-visible:outline-2 focus-visible:outline-omr-pink">
                    {t.name}
                  </Link>
                  {t.city || t.address ? <p className="mt-0.5 max-w-[28ch] truncate text-xs text-omr-lead">{[t.city, t.state].filter(Boolean).join(", ") || t.address}</p> : null}
                </Td>
                <Td>
                  <p className="font-medium">{t.adminName ?? <span className="text-omr-lead">No login</span>}</p>
                  {t.loginEmail ? <p className="text-xs text-omr-lead">{t.loginEmail}</p> : null}
                  {t.loginEmail && !t.setUp ? (
                    <div className="mt-1">
                      <Badge tone={t.welcomeEmail === "send_failed" ? "fail" : "plain"}>{t.welcomeEmail === "send_failed" ? "Welcome email not sent" : "Not set up yet"}</Badge>
                    </div>
                  ) : null}
                  {t.ownerPhone || t.phone ? (
                    <div className="mt-0.5 whitespace-nowrap text-sm">
                      <PhoneLinks phone={t.ownerPhone || t.phone} />
                    </div>
                  ) : null}
                </Td>
                <Td>
                  <PlanBadge plan={t.plan} />
                  <p className="mt-1 whitespace-nowrap text-xs text-omr-lead">{planSummary(t.plan)}</p>
                </Td>
                <Td className="text-right">{formatNumber(t.teachers)}</Td>
                <Td className="text-right">{formatNumber(t.students)}</Td>
                <Td className="whitespace-nowrap text-omr-lead">{formatDate(t.createdAt)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
      <RegisterTuitionDialog open={adding} onClose={() => setAdding(false)} onAdded={reload} />
    </>
  );
}

const PROGRAMS = (Object.keys(PROGRAM_LABEL) as ProgramKey[]).map((p) => ({ value: p, label: PROGRAM_LABEL[p] }));

const emptyForm = {
  name: "",
  phone: "",
  email: "",
  address: "",
  city: "",
  state: "",
  pincode: "",
  website: "",
  gstin: "",
  adminName: "",
  loginEmail: "",
  ownerPhone: "",
  programs: [] as ProgramKey[],
  expectedStudents: "",
  expectedTeachers: "",
  source: "",
  notes: "",
  sendWelcome: true,
};

interface Registered {
  tuition: { id: string; name: string };
  login: { email: string };
  plan: PlanView;
  welcome: { emailStatus: "sent" | "queued" | "failed"; emailError: string | null } | null;
}

function RegisterTuitionDialog({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: () => void }) {
  const { data: settingsData } = useAdminData<{ settings: PlanSettings }>(open ? "/api/admin/plan-settings" : null);
  const settings = settingsData?.settings ?? null;
  const [form, setForm] = useState(emptyForm);
  const [plan, setPlan] = useState<PlanForm | null>(null);
  const [payment, setPayment] = useState<PaymentForm>(emptyPayment);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Registered | null>(null);
  const [copied, setCopied] = useState(false);

  const [openedFor, setOpenedFor] = useState(false);
  if (open !== openedFor) {
    setOpenedFor(open);
    if (open) {
      setForm(emptyForm);
      setPlan(null);
      setPayment(emptyPayment());
      setError(null);
      setDone(null);
      setCopied(false);
    }
  }
  // The plan form starts from the saved defaults once they've loaded.
  if (open && settings && !plan) setPlan(planForm(settings));

  const set = (key: keyof typeof emptyForm) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!settings || !plan) return;
    if (!form.name.trim() || !form.phone.trim() || !form.city.trim() || !form.state.trim()) return setError("Enter the tuition's name, phone, city and state.");
    if (!form.adminName.trim() || !form.loginEmail.trim() || !form.ownerPhone.trim()) return setError("Enter the owner's name, login email and mobile.");
    setBusy(true);
    setError(null);
    try {
      const { sendWelcome, ...details } = form;
      const body = {
        ...details,
        sendWelcome,
        plan: { ...planBody(plan, settings, settings, true), payment: paymentBody(payment) },
      };
      setDone(await adminFetch<Registered>("/api/admin/tuitions", { method: "POST", body }));
      onAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't register the tuition.");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!done) return;
    await navigator.clipboard
      ?.writeText(
        `${done.tuition.name} is registered on Quest (${planSummary(done.plan)}).\n\n1. Download the Quest app from the Play Store or the App Store.\n2. Tap "First time? Set up your account".\n3. Enter ${done.login.email}, type the 6-digit code we email you, and create your password.`
      )
      .catch(() => {});
    setCopied(true);
  };

  const welcomeLine = !done?.welcome
    ? "No welcome email was sent. Send the setup steps yourself, or resend it from the tuition's Settings."
    : done.welcome.emailStatus === "failed"
      ? `The welcome email couldn't be sent. ${done.welcome.emailError ?? ""} Resend it from the tuition's Settings, or send the setup steps yourself.`
      : `A welcome email ${done.welcome.emailStatus === "queued" ? "is on its way" : "was sent"} to ${done.login.email} with the app links and how to set up their account.`;

  return (
    <Dialog
      open={open}
      title={done ? "Tuition registered" : "Register a tuition"}
      onClose={onClose}
      wide={!done}
      footer={
        done ? (
          <>
            <Button variant="secondary" onClick={copy}>{copied ? "Copied" : "Copy setup steps"}</Button>
            <Link href={`/admin/tuitions/${done.tuition.id}`} className="inline-flex rounded-lg bg-omr-pink px-4 py-2 text-sm font-semibold text-white hover:bg-omr-pink-dark">
              Open {done.tuition.name}
            </Link>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button onClick={() => submit()} busy={busy} disabled={!plan}>Register tuition</Button>
          </>
        )
      }
    >
      {done ? (
        <div className="space-y-3 text-[15px]">
          <p>
            <strong>{done.tuition.name}</strong> is registered. Plan: {planSummary(done.plan)}.
          </p>
          <p className={done.welcome?.emailStatus === "failed" ? "rounded-lg bg-omr-fail-soft px-3 py-2 text-omr-fail" : "rounded-lg bg-omr-paper px-3 py-2"}>{welcomeLine}</p>
          <p className="text-omr-lead">The owner sets their own password in the app with a code sent to their email. Nobody else ever sees it.</p>
        </div>
      ) : !settings || !plan ? (
        <Loading />
      ) : (
        <form onSubmit={submit} className="space-y-6">
          <fieldset className="space-y-3">
            <legend className="text-[15px] font-semibold">Tuition</legend>
            <Field label="Tuition name" value={form.name} onChange={set("name")} placeholder="e.g. Sharma Classes" required />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Phone" value={form.phone} onChange={set("phone")} type="tel" required />
              <Field label="Contact email" value={form.email} onChange={set("email")} type="email" hint="Optional. The login email is used if empty." />
            </div>
            <Field label="Address" value={form.address} onChange={set("address")} placeholder="Building, street, area" />
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="City" value={form.city} onChange={set("city")} required />
              <Field label="State" value={form.state} onChange={set("state")} required />
              <Field label="PIN code" value={form.pincode} onChange={set("pincode")} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Website" value={form.website} onChange={set("website")} />
              <Field label="GSTIN" value={form.gstin} onChange={set("gstin")} hint="Optional. For GST invoices later." />
            </div>
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="text-[15px] font-semibold">Owner (logs in to the app)</legend>
            <Field label="Full name" value={form.adminName} onChange={set("adminName")} placeholder="e.g. Rakesh Sharma" required />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Login email" value={form.loginEmail} onChange={set("loginEmail")} type="email" hint="The welcome email and the setup code go here." required />
              <Field label="Mobile (WhatsApp)" value={form.ownerPhone} onChange={set("ownerPhone")} type="tel" required />
            </div>
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="text-[15px] font-semibold">About the tuition</legend>
            <Checkboxes label="What it teaches" options={PROGRAMS} value={form.programs} onChange={(programs) => setForm((f) => ({ ...f, programs }))} />
            <div className="grid gap-3 sm:grid-cols-3">
              <Select
                label="Students"
                value={form.expectedStudents}
                onChange={set("expectedStudents")}
                options={[{ value: "", label: "Not known" }, ...["1-50", "51-200", "201-500", "500+"].map((v) => ({ value: v, label: v }))]}
              />
              <Select label="Teachers" value={form.expectedTeachers} onChange={set("expectedTeachers")} options={[{ value: "", label: "Not known" }, ...["1-5", "6-20", "20+"].map((v) => ({ value: v, label: v }))]} />
              <Select
                label="How they found us"
                value={form.source}
                onChange={set("source")}
                options={[
                  { value: "", label: "Not known" },
                  { value: "referral", label: "Referral" },
                  { value: "visit", label: "Our visit" },
                  { value: "ads", label: "Ads" },
                  { value: "social", label: "Social media" },
                  { value: "other", label: "Other" },
                ]}
              />
            </div>
            <TextArea label="Notes" value={form.notes} onChange={set("notes")} rows={2} hint="Only the admin console shows these." />
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="text-[15px] font-semibold">Plan</legend>
            <PlanFields form={plan} onChange={setPlan} settings={settings} from={plan.startDay} withStart />
            <PaymentFields value={payment} onChange={setPayment} />
          </fieldset>

          <label className="flex items-start gap-2 text-[15px]">
            <input type="checkbox" checked={form.sendWelcome} onChange={(e) => setForm((f) => ({ ...f, sendWelcome: e.target.checked }))} className="mt-1" />
            <span>
              Email the owner now: they&apos;re registered, their plan, the app links and how to set up their account.
              <span className="block text-xs text-omr-lead">You can resend it later from the tuition&apos;s Settings.</span>
            </span>
          </label>
          <ErrorNote message={error} />
          {/* Enter submits the form. */}
          <button type="submit" hidden />
        </form>
      )}
    </Dialog>
  );
}

export default function TuitionsRoute() {
  return (
    <Suspense>
      <TuitionsPage />
    </Suspense>
  );
}
