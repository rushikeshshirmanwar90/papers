"use client";

import { useState } from "react";
import { addDays, dayOf } from "@/lib/plan-state";
import { PlanBadge, PlanFields, PaymentFields, emptyPayment, formatDay, paymentBody, planBody, planForm, type PaymentForm, type PlanForm, type PlanSettings, type PlanView } from "../../../plans";
import { Button, Dialog, Empty, ErrorNote, Field, Loading, Panel, Table, Td, TextArea, adminFetch, formatDate, useAdminData } from "../../../ui";
import { errorText } from "./shared";

interface HistoryRow {
  id: string;
  kind: "started" | "extended" | "changed" | "ended_early";
  plan: string;
  fromValidTill: string | null;
  toValidTill: string;
  by: string;
  note: string;
  payment: { amount: number; currency: string; method: string; reference: string } | null;
  at: string;
}

const KIND: Record<HistoryRow["kind"], string> = { started: "Started", extended: "Extended", changed: "End date changed", ended_early: "Ended early" };
const METHOD: Record<string, string> = { upi: "UPI", bank: "Bank", cash: "Cash", online: "Online" };

type Action = "extend" | "set_end" | "end_now" | "start";

/** The tuition's plan: where it stands, the changes the admin can make, and its history. */
export function PlanPanel({ tuitionId, tuitionName, onChanged }: { tuitionId: string; tuitionName: string; onChanged: () => void }) {
  const { data, error, loading, reload } = useAdminData<{ plan: PlanView; history: HistoryRow[]; settings: PlanSettings }>(`/api/admin/tuitions/${tuitionId}/plan`);
  const [action, setAction] = useState<Action | null>(null);

  if (loading && !data) return <Panel title="Plan"><Loading /></Panel>;
  if (!data) return <ErrorNote message={error ?? "Couldn't load the plan."} onRetry={reload} />;
  const { plan, history, settings } = data;
  const done = () => {
    reload();
    onChanged();
  };

  return (
    <Panel
      title="Plan"
      description="How long this tuition may use the app. When it runs out (after the grace days), its teachers and students can't log in, and the owner sees only a Renew screen. Nothing is deleted."
      actions={plan.validTill ? <Button onClick={() => setAction("extend")}>Extend plan</Button> : <Button onClick={() => setAction("start")}>Set a plan</Button>}
    >
      <dl className="grid grid-cols-[auto,1fr] gap-x-6 gap-y-2 px-5 py-4 text-[15px]">
        <dt className="text-omr-lead">State</dt>
        <dd><PlanBadge plan={plan} /></dd>
        {plan.validTill ? (
          <>
            <dt className="text-omr-lead">Plan</dt>
            <dd className="font-medium">{plan.label}</dd>
            <dt className="text-omr-lead">Valid from</dt>
            <dd>{formatDay(plan.validFrom)}</dd>
            <dt className="text-omr-lead">Valid till</dt>
            <dd className="font-medium">
              {formatDay(plan.validTill)}
              {plan.daysLeft ? <span className="font-normal text-omr-lead"> · {plan.daysLeft} day{plan.daysLeft === 1 ? "" : "s"} left</span> : null}
            </dd>
            <dt className="text-omr-lead">Grace</dt>
            <dd>{plan.graceDays ? `${plan.graceDays} day${plan.graceDays === 1 ? "" : "s"}${plan.graceEndsOn ? `, until ${formatDay(plan.graceEndsOn)}` : ""}` : "None: it stops on Valid till"}</dd>
            <dt className="text-omr-lead">Reminders</dt>
            <dd>{plan.reminderDays.length ? `${plan.reminderDays.join(", ")} days before` : "None"}</dd>
          </>
        ) : (
          <>
            <dt className="text-omr-lead">Plan</dt>
            <dd className="text-omr-lead">None: this tuition has no end date. Set a plan to give it one.</dd>
          </>
        )}
      </dl>
      {plan.validTill ? (
        <div className="flex flex-wrap gap-4 border-t border-omr-rule px-5 py-3">
          <Button variant="quiet" onClick={() => setAction("set_end")}>Change end date</Button>
          {plan.state !== "expired" ? <Button variant="quiet" onClick={() => setAction("end_now")}>End plan now</Button> : null}
        </div>
      ) : null}

      <div className="border-t border-omr-rule">
        <h3 className="px-5 pt-4 text-sm font-semibold">History</h3>
        <Table head={["When", "Change", "Valid till", "Payment", "Note"]} empty={history.length ? null : <Empty title="No changes yet" />}>
          {history.map((h) => (
            <tr key={h.id}>
              <Td className="whitespace-nowrap text-omr-lead">{formatDate(h.at)}</Td>
              <Td>
                <p className="font-medium">{KIND[h.kind]}</p>
                <p className="text-xs text-omr-lead">{h.plan} · {h.by}</p>
              </Td>
              <Td className="whitespace-nowrap">
                {h.fromValidTill ? <span className="text-omr-lead">{formatDay(h.fromValidTill)} → </span> : null}
                {formatDay(h.toValidTill)}
              </Td>
              <Td className="whitespace-nowrap">{h.payment ? `₹${h.payment.amount.toLocaleString("en-IN")} · ${METHOD[h.payment.method] ?? h.payment.method}${h.payment.reference ? ` · ${h.payment.reference}` : ""}` : <span className="text-omr-lead">None</span>}</Td>
              <Td className="max-w-[24ch] text-omr-lead">{h.note || ""}</Td>
            </tr>
          ))}
        </Table>
      </div>

      <ChangePlanDialog action={action} tuitionId={tuitionId} tuitionName={tuitionName} plan={plan} settings={settings} onClose={() => setAction(null)} onDone={done} />
    </Panel>
  );
}

function ChangePlanDialog({
  action,
  tuitionId,
  tuitionName,
  plan,
  settings,
  onClose,
  onDone,
}: {
  action: Action | null;
  tuitionId: string;
  tuitionName: string;
  plan: PlanView;
  settings: PlanSettings;
  onClose: () => void;
  onDone: () => void;
}) {
  const today = dayOf(Date.now());
  // The tuition's own grace and reminders are what "unchanged" means when extending.
  const own = plan.validTill ? { ...settings, graceDays: plan.graceDays, reminderDays: plan.reminderDays } : settings;
  const [form, setForm] = useState<PlanForm>(() => planForm(own, plan.code && own.presets.some((p) => p.code === plan.code) ? plan.code : own.defaultPreset));
  const [validTill, setValidTill] = useState("");
  const [note, setNote] = useState("");
  const [payment, setPayment] = useState<PaymentForm>(emptyPayment);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [openedFor, setOpenedFor] = useState<Action | null>(null);
  if (action !== openedFor) {
    setOpenedFor(action);
    if (action) {
      setForm(planForm(own, plan.code && own.presets.some((p) => p.code === plan.code) ? plan.code : own.defaultPreset));
      setValidTill(plan.validTill ?? "");
      setNote("");
      setPayment(emptyPayment());
      setError(null);
    }
  }

  // An extension adds to what's left, or starts today once it has run out.
  const nextDay = plan.validTill ? addDays(plan.validTill, 1) : today;
  const extendFrom = nextDay > today ? nextDay : today;

  const save = async () => {
    if (!action) return;
    setBusy(true);
    setError(null);
    try {
      const body =
        action === "set_end"
          ? { action, validTill, note }
          : action === "end_now"
            ? { action, note }
            : { action, ...planBody(form, settings, own, action === "start"), note, payment: paymentBody(payment) };
      await adminFetch(`/api/admin/tuitions/${tuitionId}/plan`, { method: "POST", body });
      onDone();
      onClose();
    } catch (e) {
      setError(errorText(e, "Couldn't change the plan."));
    } finally {
      setBusy(false);
    }
  };

  const title = { extend: "Extend plan", start: "Set a plan", set_end: "Change end date", end_now: `End ${tuitionName}'s plan now?` }[action ?? "extend"];
  const confirm = { extend: "Extend plan", start: "Set plan", set_end: "Save end date", end_now: "End plan now" }[action ?? "extend"];

  return (
    <Dialog
      open={!!action}
      title={title}
      onClose={onClose}
      wide={action === "extend" || action === "start"}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant={action === "end_now" ? "danger" : "primary"} onClick={save} busy={busy}>{confirm}</Button>
        </>
      }
    >
      {action === "extend" || action === "start" ? (
        <>
          {action === "extend" ? (
            <p className="text-[15px] text-omr-lead">
              {nextDay > today
                ? `The new time starts after the current Valid till (${formatDay(plan.validTill)}), so no days are lost.`
                : "The plan has run out, so the new time starts today."}
            </p>
          ) : null}
          <PlanFields form={form} onChange={setForm} settings={settings} from={extendFrom} withStart={action === "start"} />
          <PaymentFields value={payment} onChange={setPayment} />
          <TextArea label="Note (optional)" value={note} onChange={setNote} rows={2} />
        </>
      ) : action === "set_end" ? (
        <>
          <p className="text-[15px] text-omr-lead">For corrections and goodwill days. To sell more time, use Extend plan.</p>
          <Field label="New Valid till" type="date" value={validTill} onChange={setValidTill} hint="The last day the app works, before any grace days." />
          <TextArea label="Why (required)" value={note} onChange={setNote} rows={2} />
        </>
      ) : action === "end_now" ? (
        <>
          <p className="text-[15px]">
            Its teachers and students can&apos;t log in from now on, with no grace days, and the owner sees only the Renew screen. Nothing is deleted; extending the plan lets everyone back in.
          </p>
          <TextArea label="Why (required)" value={note} onChange={setNote} rows={2} />
        </>
      ) : null}
      <ErrorNote message={error} />
    </Dialog>
  );
}
