"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import {
  Badge,
  Button,
  Choice,
  DownloadButton,
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  PhoneLinks,
  Pager,
  Panel,
  ResetPasswordDialog,
  SearchBox,
  Select,
  Status,
  Table,
  Td,
  RowActions,
  adminFetch,
  timeAgo,
  useAdminData,
  useDebounced,
} from "./ui";

// Everyone of one role across every tuition: the network-wide Teachers and
// Students pages. Adding people happens inside a tuition (they belong to one).

export interface PersonRow {
  id: string;
  name: string;
  email: string;
  phone: string;
  parentPhone: string;
  role: "tuition" | "teacher" | "student" | null;
  active: boolean;
  locked: boolean;
  invited: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  subjects: string[];
  program: string | null;
  standard: string | null;
  batch: string | null;
  tuition: { id: string; name: string; active: boolean } | null;
}

type StatusFilter = "all" | "active" | "off" | "locked" | "invited";

export function PeopleDirectory({ role }: { role: "teacher" | "student" }) {
  const params = useSearchParams();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const query = useDebounced(search);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [page, setPage] = useState(1);
  const tuitionId = params.get("tuition") ?? "";
  const [resetting, setResetting] = useState<PersonRow | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // A new filter starts again from page 1.
  const filterKey = `${query}|${status}|${tuitionId}`;
  const [lastFilter, setLastFilter] = useState(filterKey);
  if (filterKey !== lastFilter) {
    setLastFilter(filterKey);
    setPage(1);
  }

  const qs = new URLSearchParams({ role, page: String(page), limit: "50" });
  if (query) qs.set("q", query);
  if (status !== "all") qs.set("status", status);
  if (tuitionId) qs.set("tuitionId", tuitionId);
  const { data, error, loading, reload } = useAdminData<{ users: PersonRow[]; total: number; page: number; pages: number }>(`/api/admin/users?${qs}`);
  const tuitions = useAdminData<{ tuitions: { id: string; name: string }[] }>("/api/admin/tuitions");
  const people = data?.users ?? [];
  const exportQs = new URLSearchParams(qs);
  exportQs.delete("page");
  exportQs.delete("limit");
  const noun = role === "teacher" ? "teacher" : "student";

  const setActive = async (p: PersonRow, active: boolean) => {
    setActionError(null);
    try {
      await adminFetch(`/api/admin/users/${p.id}`, { method: "PATCH", body: { active } });
      reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Couldn't change that.");
    }
  };

  const setTuition = (id: string) => router.replace(id ? `?tuition=${id}` : "?", { scroll: false });

  return (
    <>
      <PageHeader
        actions={<DownloadButton href={`/api/admin/users/export?role=${role}`} label={role === "student" ? "Download all students' data" : "Download all teachers' data"} />}
        title={role === "teacher" ? "Teachers" : "Students"}
        description={
          role === "teacher"
            ? "Every teacher in every tuition. To add one, open their tuition and use Teachers there."
            : "Every student in every tuition. To add or move one, open their tuition and use Students there."
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox value={search} onChange={setSearch} placeholder="Name, email or phone number" label={`Search ${noun}s`} />
        <div className="w-64">
          <Select
            label="Tuition"
            hideLabel
            value={tuitionId}
            onChange={setTuition}
            options={[{ value: "", label: "All tuitions" }, ...(tuitions.data?.tuitions ?? []).map((t) => ({ value: t.id, label: t.name }))]}
          />
        </div>
        <Choice<StatusFilter>
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: "All" },
            { value: "active", label: "Active" },
            { value: "off", label: "Turned off" },
            { value: "locked", label: "Locked out" },
            ...(role === "student" ? [{ value: "invited" as const, label: "Not activated" }] : []),
          ]}
        />
        {query || tuitionId || status !== "all" ? <DownloadButton href={`/api/admin/users/export?${exportQs}`} label="Download this list" /> : null}
      </div>
      <ErrorNote message={error ?? actionError} onRetry={error ? reload : undefined} />
      <Panel>
        {loading && !data ? (
          <Loading />
        ) : (
          <Table
            head={role === "teacher" ? ["Teacher", "Phone", "Tuition", "Subjects", "Status", "Last login", ""] : ["Student", "Phone", "Parent's phone", "Tuition", "Batch", "Status", "Last login", ""]}
            empty={people.length ? null : <Empty title={query ? `No ${noun} matches "${query}"` : `No ${noun}s here`}>{query ? "Try their email, or part of their name." : "Try another tuition or status."}</Empty>}
          >
            {people.map((p) => (
              <tr key={p.id} className="hover:bg-omr-paper/60">
                <Td>
                  <Link href={`/admin/people/${p.id}`} className="font-semibold hover:text-omr-pink">
                    {p.name}
                  </Link>
                  <p className="text-xs text-omr-lead">{p.email}</p>
                </Td>
                <Td className="whitespace-nowrap">
                  <PhoneLinks phone={p.phone} />
                </Td>
                {role === "student" ? (
                  <Td className="whitespace-nowrap">
                    <PhoneLinks phone={p.parentPhone} />
                  </Td>
                ) : null}
                <Td>
                  {p.tuition ? (
                    <>
                      <Link href={`/admin/tuitions/${p.tuition.id}?tab=${role}s`} className="hover:text-omr-pink">
                        {p.tuition.name}
                      </Link>
                      {!p.tuition.active ? <p className="text-xs text-omr-fail">Tuition turned off</p> : null}
                    </>
                  ) : (
                    <span className="text-omr-lead">None</span>
                  )}
                </Td>
                {role === "teacher" ? (
                  <Td>{p.subjects.join(", ") || <span className="text-omr-lead">None</span>}</Td>
                ) : (
                  <Td>
                    {p.batch ?? <span className="text-omr-lead">No batch</span>}
                    <p className="whitespace-nowrap text-xs text-omr-lead">
                      {p.program ?? "Program not set"}
                      {p.standard ? `, ${p.standard}` : ""}
                    </p>
                  </Td>
                )}
                <Td>
                  <div className="flex flex-col items-start gap-1">
                    <Status active={p.active} locked={p.locked} />
                    {p.invited ? <Badge tone="pink">Not activated</Badge> : null}
                  </div>
                </Td>
                <Td className="whitespace-nowrap text-omr-lead">{timeAgo(p.lastLoginAt)}</Td>
                <Td>
                  <RowActions>
                    <Button variant="quiet" onClick={() => setResetting(p)}>
                      {p.locked ? "Unlock and reset" : "Reset password"}
                    </Button>
                    <Button variant="quiet" onClick={() => setActive(p, !p.active)}>
                      {p.active ? "Turn login off" : "Turn login on"}
                    </Button>
                  </RowActions>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
      {data ? <Pager page={data.page} pages={data.pages} total={data.total} onPage={setPage} /> : null}
      <ResetPasswordDialog
        open={!!resetting}
        name={resetting?.name ?? ""}
        email={resetting?.email ?? ""}
        endpoint={resetting ? `/api/admin/users/${resetting.id}/password` : ""}
        onClose={() => {
          setResetting(null);
          reload();
        }}
      />
    </>
  );
}
