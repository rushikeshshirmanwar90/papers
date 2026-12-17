"use client";

import { useState } from "react";
import { Badge, Bubble, Choice, Empty, ErrorNote, Loading, PageHeader, Panel, Select, Table, Td, useAdminData } from "../../../admin/ui";
import type { Batch } from "../../../admin/(console)/tuitions/[id]/shared";
import { STATUS_LABEL, type TestStatus, type TestSummary } from "./shared";

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "No end";

export default function TestsPage() {
  const [batchId, setBatchId] = useState("all");
  const [status, setStatus] = useState<TestStatus | "all">("all");
  const { data, error, loading, reload } = useAdminData<{ tests: TestSummary[] }>(`/api/tests${batchId !== "all" ? `?batchId=${batchId}` : ""}`);
  const batches = useAdminData<{ batches: Batch[] }>("/api/tuition/batches");
  const all = data?.tests ?? [];
  const list = status === "all" ? all : all.filter((t) => t.status === status);
  const count = (s: TestStatus) => all.filter((t) => t.status === s).length;

  return (
    <>
      <PageHeader title="Tests" description="Every test your teachers have set, with how many students took it. Tests are made, monitored and marked in the app." />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Choice<TestStatus | "all">
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: `All (${all.length})` },
            { value: "open", label: `Open now (${count("open")})` },
            { value: "scheduled", label: `Scheduled (${count("scheduled")})` },
            { value: "closed", label: `Closed (${count("closed")})` },
          ]}
        />
        <div className="w-60">
          <Select label="Batch" hideLabel value={batchId} onChange={setBatchId} options={[{ value: "all", label: "All batches" }, ...(batches.data?.batches ?? []).map((b) => ({ value: b.id, label: b.name }))]} />
        </div>
      </div>
      <ErrorNote message={error} onRetry={reload} />
      <Panel>
        {loading && !data ? (
          <Loading />
        ) : (
          <Table head={["Test", "Batch", "Status", "Opens", "Closes", "Took it", "Average"]} empty={list.length ? null : <Empty title="No tests here">Teachers set tests for their batches in the app.</Empty>}>
            {list.map((t) => (
              <tr key={t.id}>
                <Td>
                  <p className="font-semibold">{t.title}</p>
                  <p className="text-xs text-omr-lead">
                    {t.subject}
                    {t.teacher.name ? ` · ${t.teacher.name}` : ""} · {t.durationMinutes} min · {t.maxScore} marks
                  </p>
                </Td>
                <Td>{(t.batches?.length ? t.batches.map((b) => b.name) : [t.batch.name]).join(", ") || <span className="text-omr-lead">Former batch</span>}</Td>
                <Td>{t.status === "open" ? <Badge tone="pink">{STATUS_LABEL.open}</Badge> : <Badge>{STATUS_LABEL[t.status]}</Badge>}</Td>
                <Td className="whitespace-nowrap text-omr-lead">{when(t.opensAt)}</Td>
                <Td className="whitespace-nowrap text-omr-lead">{when(t.closesAt)}</Td>
                <Td className="whitespace-nowrap text-right">
                  <span className="inline-flex items-center gap-2">
                    <Bubble on={t.submitted > 0} size={10} />
                    {t.submitted}
                    {t.batchStudents ? <span className="text-omr-lead">/ {t.batchStudents}</span> : null}
                  </span>
                </Td>
                <Td className="whitespace-nowrap text-right">{t.averageScore === null ? <span className="text-omr-lead">—</span> : `${t.averageScore} / ${t.maxScore}`}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
    </>
  );
}
