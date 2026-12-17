"use client";

import { useState } from "react";
import { Badge, Button, Checkboxes, ConfirmDialog, Dialog, Empty, ErrorNote, Field, Loading, PageHeader, Panel, Select, adminFetch, useAdminData } from "../../../admin/ui";
import { errorText, type Batch, type Subject, type Teacher } from "../../../admin/(console)/tuitions/[id]/shared";

interface Entry {
  id: string;
  batch: { id: string; name: string; venue: string };
  teacher: { id: string; name: string };
  subject: Subject;
  day: number;
  start: string;
  end: string;
  note: string;
}

// Monday first, as a week is read in India; Sunday last.
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const time12 = (t: string) => {
  const h = Number(t.slice(0, 2));
  return `${h % 12 || 12}:${t.slice(3)} ${h >= 12 ? "PM" : "AM"}`;
};

export default function TimetablePage() {
  const [batchId, setBatchId] = useState("all");
  const { data, error, loading, reload } = useAdminData<{ entries: Entry[] }>(`/api/timetable${batchId !== "all" ? `?batchId=${batchId}` : ""}`);
  const batches = useAdminData<{ batches: Batch[] }>("/api/tuition/batches");
  const teachers = useAdminData<{ teachers: Teacher[]; self: Teacher }>("/api/tuition/teachers");
  const [editing, setEditing] = useState<Entry | "new" | null>(null);
  const [removing, setRemoving] = useState<Entry | null>(null);
  const entries = data?.entries ?? [];
  const batchList = batches.data?.batches ?? [];

  return (
    <>
      <PageHeader
        title="Timetable"
        description="The weekly classes of every batch. Students and teachers see them in the app and are told when a class changes."
        actions={<Button onClick={() => setEditing("new")} disabled={!batchList.length}>Add a class</Button>}
      />
      <div className="w-64">
        <Select label="Batch" hideLabel value={batchId} onChange={setBatchId} options={[{ value: "all", label: "All batches" }, ...batchList.map((b) => ({ value: b.id, label: b.name }))]} />
      </div>
      <ErrorNote message={error} onRetry={reload} />
      {loading && !data ? (
        <Panel>
          <Loading />
        </Panel>
      ) : !entries.length ? (
        <Panel>
          <Empty title="No classes yet">{batchList.length ? "Add the first class of the week." : "Create a batch first, then add its classes."}</Empty>
        </Panel>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {WEEK.map((day) => {
            const classes = entries.filter((e) => e.day === day);
            return (
              <Panel key={day} title={DAY[day]} description={classes.length ? `${classes.length} class${classes.length === 1 ? "" : "es"}` : "No classes"}>
                <ul className="divide-y divide-omr-rule">
                  {classes.map((e) => (
                    <li key={e.id} className="px-5 py-3 text-sm">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-semibold">
                            {time12(e.start)} – {time12(e.end)}
                          </p>
                          <p className="mt-0.5">
                            {e.subject} · {e.batch.name}
                          </p>
                          <p className="mt-0.5 text-xs text-omr-lead">
                            {e.teacher.name ? e.teacher.name : <Badge tone="fail">No teacher</Badge>}
                            {e.batch.venue ? ` · ${e.batch.venue}` : ""}
                            {e.note ? ` · ${e.note}` : ""}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col items-end">
                          <Button variant="quiet" onClick={() => setEditing(e)}>Edit</Button>
                          <Button variant="quiet" onClick={() => setRemoving(e)}>Delete</Button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </Panel>
            );
          })}
        </div>
      )}

      <ClassDialog
        open={editing !== null}
        entry={editing === "new" ? null : editing}
        batches={batchList}
        preferBatch={batchId !== "all" ? batchId : undefined}
        teachers={teachers.data ? [...teachers.data.teachers.filter((t) => t.active), { ...teachers.data.self, name: `${teachers.data.self.name} (owner)` }] : []}
        onClose={() => setEditing(null)}
        onSaved={reload}
      />
      <ConfirmDialog
        open={!!removing}
        title="Delete this class?"
        confirmLabel="Delete class"
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          await adminFetch(`/api/timetable/${removing!.id}`, { method: "DELETE" });
          reload();
        }}
      >
        {removing ? (
          <p>
            {removing.subject} for {removing.batch.name}, {DAY[removing.day]} {time12(removing.start)} – {time12(removing.end)}. Its students and teacher are told.
          </p>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

function ClassDialog({
  open,
  entry,
  batches,
  preferBatch,
  teachers,
  onClose,
  onSaved,
}: {
  open: boolean;
  entry: Entry | null;
  batches: Batch[];
  preferBatch?: string;
  teachers: Teacher[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [batchId, setBatchId] = useState("");
  const [subject, setSubject] = useState<string>("");
  const [days, setDays] = useState<string[]>([]);
  const [start, setStart] = useState("16:00");
  const [end, setEnd] = useState("17:00");
  const [teacherId, setTeacherId] = useState("auto");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [openedFor, setOpenedFor] = useState(false);
  if (open !== openedFor) {
    setOpenedFor(open);
    if (open) {
      const b = entry ? entry.batch.id : preferBatch ?? batches[0]?.id ?? "";
      setBatchId(b);
      setSubject(entry?.subject ?? batches.find((x) => x.id === b)?.subjects[0] ?? "");
      setDays(entry ? [String(entry.day)] : []);
      setStart(entry?.start ?? "16:00");
      setEnd(entry?.end ?? "17:00");
      setTeacherId(entry ? entry.teacher.id || "none" : "auto");
      setNote(entry?.note ?? "");
      setError(null);
    }
  }

  const batch = batches.find((b) => b.id === batchId);
  const pickBatch = (id: string) => {
    setBatchId(id);
    const subjects = batches.find((b) => b.id === id)?.subjects ?? [];
    if (!subjects.includes(subject as Subject)) setSubject(subjects[0] ?? "");
  };
  // The batch's own teacher for the subject comes first; any teacher of the subject may take it.
  const fitting = teachers.filter((t) => batch?.teachers.some((bt) => bt.teacherId === t.id && bt.subject === subject) || t.subjects.includes(subject as Subject));

  const save = async () => {
    if (!batchId) return setError("Pick a batch.");
    if (!subject) return setError("Pick a subject.");
    if (!days.length) return setError("Pick at least one day.");
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { batchId, subject, start, end, note };
      if (teacherId !== "auto") body.teacherId = teacherId === "none" ? null : teacherId;
      if (entry) body.day = Number(days[0]);
      else body.days = days.map(Number);
      await adminFetch(entry ? `/api/timetable/${entry.id}` : "/api/timetable", { method: entry ? "PATCH" : "POST", body });
      onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e, "Couldn't save the class."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={entry ? "Edit class" : "Add a class"}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} busy={busy}>{entry ? "Save changes" : "Add class"}</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Select label="Batch" value={batchId} onChange={pickBatch} options={batches.map((b) => ({ value: b.id, label: b.name }))} />
        <Select label="Subject" value={subject} onChange={setSubject} options={(batch?.subjects ?? []).map((s) => ({ value: s, label: s }))} />
      </div>
      {entry ? (
        <Select label="Day" value={days[0] ?? ""} onChange={(d) => setDays([d])} options={WEEK.map((d) => ({ value: String(d), label: DAY[d] }))} />
      ) : (
        <Checkboxes label="Days" options={WEEK.map((d) => ({ value: String(d), label: DAY[d].slice(0, 3) }))} value={days} onChange={setDays} hint="The same class is added on each day picked." />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Starts" type="time" value={start} onChange={setStart} required />
        <Field label="Ends" type="time" value={end} onChange={setEnd} required />
      </div>
      <Select
        label="Teacher"
        value={teacherId}
        onChange={setTeacherId}
        options={[
          ...(entry ? [] : [{ value: "auto", label: "The batch's teacher for this subject" }]),
          { value: "none", label: "No teacher for now" },
          ...fitting.map((t) => ({ value: t.id, label: t.name })),
          ...(entry?.teacher.id && !fitting.some((t) => t.id === entry.teacher.id) ? [{ value: entry.teacher.id, label: entry.teacher.name }] : []),
        ]}
      />
      <Field label="Note" value={note} onChange={setNote} placeholder="Optional, e.g. Room 2 or Doubt session" />
      <ErrorNote message={error} />
    </Dialog>
  );
}
