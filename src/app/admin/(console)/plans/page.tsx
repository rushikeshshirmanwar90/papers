"use client";

import { useState } from "react";
import { presetLength, type PlanPreset, type PlanSettings } from "../../plans";
import { Button, ErrorNote, Field, Loading, PageHeader, Panel, Select, adminFetch, useAdminData } from "../../ui";

interface Row {
  code: string;
  label: string;
  unit: "days" | "months";
  amount: string;
}

const rowOf = (p: PlanPreset): Row => ({ code: p.code, label: p.label, unit: p.days ? "days" : "months", amount: String(p.days ?? p.months ?? "") });

/**
 * The defaults the Register and Extend forms start from (lib/plan.ts): the plans
 * offered, grace days and reminder days. Each tuition can still be given its
 * own numbers, and saving here never moves a tuition's dates.
 */
export default function PlanSettingsPage() {
  const { data, error, loading, reload } = useAdminData<{ settings: PlanSettings; builtIn: PlanSettings }>("/api/admin/plan-settings");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [graceDays, setGraceDays] = useState("");
  const [reminderDays, setReminderDays] = useState("");
  const [defaultPreset, setDefaultPreset] = useState("");
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const fill = (s: PlanSettings) => {
    setRows(s.presets.map(rowOf));
    setGraceDays(String(s.graceDays));
    setReminderDays(s.reminderDays.join(", "));
    setDefaultPreset(s.defaultPreset);
  };
  if (data && !rows) fill(data.settings);

  if (loading && !data) return <Loading />;
  if (!data || !rows) return <ErrorNote message={error ?? "Couldn't load the plan settings."} onRetry={reload} />;

  const setRow = (i: number, change: Partial<Row>) => {
    setSaved(false);
    setRows(rows.map((r, j) => (j === i ? { ...r, ...change } : r)));
  };

  const save = async () => {
    setBusy(true);
    setSaveError(null);
    setSaved(false);
    try {
      const body = {
        graceDays,
        reminderDays: reminderDays.split(/[\s,]+/).filter(Boolean).map(Number),
        presets: rows.map((r) => ({ code: r.code || undefined, label: r.label, [r.unit]: r.amount })),
        defaultPreset,
      };
      const result = await adminFetch<{ settings: PlanSettings }>("/api/admin/plan-settings", { method: "PUT", body });
      fill(result.settings);
      setSaved(true);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Plan settings"
        description="What the Register and Extend forms start with. You can still give any tuition its own length, grace and reminders there. Saving here never changes a tuition's dates."
        actions={<Button onClick={save} busy={busy}>Save settings</Button>}
      />
      <ErrorNote message={saveError} />
      {saved ? <p className="rounded-lg bg-omr-paper px-4 py-3 text-[15px]">Saved. New registrations and extensions start from these.</p> : null}

      <Panel title="Plans offered" description="Each is a number of days or of calendar months.">
        <div className="space-y-3 px-5 py-4">
          {rows.map((r, i) => (
            <div key={i} className="grid items-end gap-3 sm:grid-cols-[2fr,1fr,1fr,auto]">
              <Field label="Name" value={r.label} onChange={(label) => setRow(i, { label })} placeholder="e.g. Free trial" />
              <Field label="Length" type="number" value={r.amount} onChange={(amount) => setRow(i, { amount })} />
              <Select<Row["unit"]>
                label="Unit"
                value={r.unit}
                onChange={(unit) => setRow(i, { unit })}
                options={[
                  { value: "days", label: "Days" },
                  { value: "months", label: "Months" },
                ]}
              />
              <Button
                variant="quiet"
                disabled={rows.length === 1}
                onClick={() => {
                  setSaved(false);
                  setRows(rows.filter((_, j) => j !== i));
                }}
              >
                Remove
              </Button>
            </div>
          ))}
          <Button
            variant="secondary"
            onClick={() => {
              setSaved(false);
              setRows([...rows, { code: "", label: "", unit: "months", amount: "1" }]);
            }}
          >
            Add a plan
          </Button>
        </div>
      </Panel>

      <Panel title="Defaults">
        <div className="grid gap-4 px-5 py-4 sm:grid-cols-3">
          <Select
            label="New registrations start on"
            value={defaultPreset}
            onChange={(v) => {
              setSaved(false);
              setDefaultPreset(v);
            }}
            options={rows.filter((r) => r.code).map((r) => ({ value: r.code, label: r.label }))}
            hint="A plan you just added can be chosen once saved."
          />
          <Field
            label="Grace days"
            type="number"
            value={graceDays}
            onChange={(v) => {
              setSaved(false);
              setGraceDays(v);
            }}
            hint="After Valid till, everything still works this many days. 0 stops it at once."
          />
          <Field
            label="Reminder days"
            value={reminderDays}
            onChange={(v) => {
              setSaved(false);
              setReminderDays(v);
            }}
            hint="Days before Valid till the owner is reminded, e.g. 7, 1."
          />
        </div>
        <p className="border-t border-omr-rule px-5 py-3 text-sm text-omr-lead">
          Built in, if nothing is saved: {data.builtIn.presets.map((p) => `${p.label} (${presetLength(p)})`).join(", ")}; {data.builtIn.graceDays} grace days; reminders {data.builtIn.reminderDays.join(" and ")} days before.
        </p>
      </Panel>
    </>
  );
}
