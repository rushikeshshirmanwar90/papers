"use client";

import { useState } from "react";
import { Badge, Bubble, Button, Empty, ErrorNote, Loading, Panel, RowActions, Select, Table, Td, adminFetch, timeAgo, useAdminData } from "../../../ui";
import { errorText, programLabel, type Batch, type ProgramKey } from "./shared";

interface TeacherRequest {
  id: string;
  createdAt: string;
  subjects: string[];
  person: { name: string; email: string; emailVerified: boolean };
}

interface Enrollment {
  id: string;
  createdAt: string;
  source: "join_code" | "admin_created";
  name: string;
  email: string | null;
  phone: string | null;
  batch: { id: string; name: string; program: ProgramKey | null; standard: string | null } | null;
}

interface Result {
  approved: number;
  rejected: number;
  failed: { id: string; name: string; reason: string }[];
}

/** Who's waiting to get in: teachers with the teacher code, students with a batch code or added without a batch. */
export function RequestsTab({ tuitionId, onChanged }: { tuitionId: string; onChanged: () => void }) {
  const teachers = useAdminData<{ requests: TeacherRequest[] }>("/api/tuition/join-requests", tuitionId);
  const students = useAdminData<{ enrollments: Enrollment[] }>("/api/tuition/enrollments", tuitionId);
  const batches = useAdminData<{ batches: Batch[] }>("/api/tuition/batches", tuitionId);
  const [selected, setSelected] = useState<string[]>([]);
  const [chosenBatch, setChosenBatch] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const enrollments = students.data?.enrollments ?? [];
  const withBatch = enrollments.filter((e) => e.batch);
  const withoutBatch = enrollments.filter((e) => !e.batch);
  const changed = () => {
    teachers.reload();
    students.reload();
    onChanged();
  };

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    setNote(null);
    try {
      const result = (await fn()) as Partial<Result> | undefined;
      if (result && Array.isArray(result.failed) && result.failed.length) {
        setNote(`${result.failed.length} couldn't be decided: ${result.failed.map((f) => `${f.name} (${f.reason})`).join("; ")}`);
      }
      setSelected([]);
      changed();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const decide = (ids: string[], action: "approve" | "reject" | "dismiss", batchId?: string) =>
    run(`${action}:${ids.join(",")}`, () => adminFetch<Result>("/api/tuition/enrollments/decide", { method: "POST", body: { ids, action, ...(batchId ? { batchId } : {}) }, tuitionId }));

  const allSelected = withBatch.length > 0 && selected.length === withBatch.length;

  return (
    <>
      <ErrorNote message={error} />
      {note ? <p role="status" className="rounded-lg border border-omr-rule bg-omr-sheet px-4 py-2.5 text-sm">{note}</p> : null}

      <Panel
        title={`Students asking to join a batch (${withBatch.length})`}
        description="From a batch's joining code, or added by the tuition with approval needed."
        actions={
          selected.length ? (
            <div className="flex gap-2">
              <Button variant="secondary" busy={busy?.startsWith("reject:")} onClick={() => decide(selected, "reject")}>Reject {selected.length}</Button>
              <Button busy={busy?.startsWith("approve:")} onClick={() => decide(selected, "approve")}>Approve {selected.length}</Button>
            </div>
          ) : null
        }
      >
        <ErrorNote message={students.error} onRetry={students.reload} />
        {students.loading && !students.data ? (
          <Loading />
        ) : (
          <Table head={["", "Student", "Batch", "How", "Asked", ""]} empty={withBatch.length ? null : <Empty title="Nobody waiting">New requests show up here.</Empty>}>
            {withBatch.length ? (
              <tr className="bg-omr-paper/50">
                <Td>
                  <button type="button" role="checkbox" aria-checked={allSelected} aria-label="Select all" onClick={() => setSelected(allSelected ? [] : withBatch.map((e) => e.id))}>
                    <Bubble on={allSelected} tone="pink" size={14} />
                  </button>
                </Td>
                <Td className="text-sm text-omr-lead">Select all</Td>
                <Td>{""}</Td>
                <Td>{""}</Td>
                <Td>{""}</Td>
                <Td>{""}</Td>
              </tr>
            ) : null}
            {withBatch.map((e) => {
              const on = selected.includes(e.id);
              return (
                <tr key={e.id}>
                  <Td>
                    <button type="button" role="checkbox" aria-checked={on} aria-label={`Select ${e.name}`} onClick={() => setSelected(on ? selected.filter((x) => x !== e.id) : [...selected, e.id])}>
                      <Bubble on={on} tone="pink" size={14} />
                    </button>
                  </Td>
                  <Td>
                    <p className="font-semibold">{e.name}</p>
                    {e.email ? <p className="text-xs text-omr-lead">{e.email}</p> : null}
                  </Td>
                  <Td>
                    {e.batch!.name}
                    <p className="text-xs text-omr-lead">
                      {programLabel(e.batch!.program)}
                      {e.batch!.standard ? `, ${e.batch!.standard}` : ""}
                    </p>
                  </Td>
                  <Td>{e.source === "join_code" ? <Badge>Joining code</Badge> : <Badge tone="pink">Added by tuition</Badge>}</Td>
                  <Td className="whitespace-nowrap text-omr-lead">{timeAgo(e.createdAt)}</Td>
                  <Td>
                    <RowActions>
                      <Button variant="quiet" onClick={() => decide([e.id], "approve")}>Approve</Button>
                      <Button variant="quiet" onClick={() => decide([e.id], "reject")}>Reject</Button>
                    </RowActions>
                  </Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Panel>

      <Panel title={`Students waiting for a batch (${withoutBatch.length})`} description="Added to the tuition without a batch. Pick one and approve.">
        {students.loading && !students.data ? (
          <Loading />
        ) : (
          <Table head={["Student", "Batch to put them in", "Added", ""]} empty={withoutBatch.length ? null : <Empty title="Nobody waiting">Students added without a batch show up here.</Empty>}>
            {withoutBatch.map((e) => {
              const options = batches.data?.batches ?? [];
              const pick = chosenBatch[e.id] ?? "";
              return (
                <tr key={e.id}>
                  <Td>
                    <p className="font-semibold">{e.name}</p>
                    <p className="text-xs text-omr-lead">
                      {e.email}
                      {e.phone ? `, ${e.phone}` : ""}
                    </p>
                  </Td>
                  <Td>
                    <div className="w-56">
                      <Select
                        label={`Batch for ${e.name}`}
                        hideLabel
                        value={pick}
                        onChange={(v) => setChosenBatch((c) => ({ ...c, [e.id]: v }))}
                        options={[{ value: "", label: "Choose a batch…" }, ...options.map((b) => ({ value: b.id, label: `${b.name} (${programLabel(b.program)}, ${b.standard ?? "11th & 12th"})` }))]}
                      />
                    </div>
                  </Td>
                  <Td className="whitespace-nowrap text-omr-lead">{timeAgo(e.createdAt)}</Td>
                  <Td>
                    <RowActions>
                      <Button variant="quiet" disabled={!pick} onClick={() => decide([e.id], "approve", pick)}>Put in batch</Button>
                      <Button variant="quiet" onClick={() => decide([e.id], "dismiss")}>Dismiss</Button>
                    </RowActions>
                  </Td>
                </tr>
              );
            })}
          </Table>
        )}
      </Panel>

      <Panel title={`Teachers asking to join (${teachers.data?.requests.length ?? 0})`} description="From the tuition's teacher joining code (Settings).">
        <ErrorNote message={teachers.error} onRetry={teachers.reload} />
        {teachers.loading && !teachers.data ? (
          <Loading />
        ) : (
          <Table head={["Teacher", "Subjects", "Asked", ""]} empty={teachers.data?.requests.length ? null : <Empty title="Nobody waiting">Teacher requests show up here.</Empty>}>
            {(teachers.data?.requests ?? []).map((r) => (
              <tr key={r.id}>
                <Td>
                  <p className="font-semibold">{r.person.name}</p>
                  <p className="text-xs text-omr-lead">
                    {r.person.email} {r.person.emailVerified ? null : <Badge tone="fail">Email not verified</Badge>}
                  </p>
                </Td>
                <Td>{r.subjects.join(", ") || <span className="text-omr-lead">None given</span>}</Td>
                <Td className="whitespace-nowrap text-omr-lead">{timeAgo(r.createdAt)}</Td>
                <Td>
                  <RowActions>
                    <Button variant="quiet" onClick={() => run(`accept:${r.id}`, () => adminFetch(`/api/tuition/join-requests/${r.id}/accept`, { method: "POST", tuitionId }))}>Accept</Button>
                    <Button variant="quiet" onClick={() => run(`reject:${r.id}`, () => adminFetch(`/api/tuition/join-requests/${r.id}/reject`, { method: "POST", tuitionId }))}>Reject</Button>
                  </RowActions>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
    </>
  );
}
