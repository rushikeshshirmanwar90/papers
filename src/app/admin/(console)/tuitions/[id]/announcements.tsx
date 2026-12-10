"use client";

import { useState } from "react";
import { Badge, Button, Checkboxes, ConfirmDialog, Dialog, Empty, ErrorNote, Field, Loading, Panel, Select, TextArea, adminFetch, formatDate, useAdminData } from "../../../ui";
import { errorText, type Batch } from "./shared";

interface Announcement {
  id: string;
  kind: "schedule" | "update";
  title: string;
  body: string;
  createdAt: string;
  author: { id: string; name: string; role: string };
  batches: { id: string; name: string }[];
  allBatches: boolean;
}

export function AnnouncementsTab({ tuitionId, ownerName }: { tuitionId: string; ownerName: string | null }) {
  const { data, error, loading, reload } = useAdminData<{ announcements: Announcement[] }>("/api/announcements?limit=100", tuitionId);
  const batches = useAdminData<{ batches: Batch[] }>("/api/tuition/batches", tuitionId);
  const [composing, setComposing] = useState(false);
  const [removing, setRemoving] = useState<Announcement | null>(null);
  const list = data?.announcements ?? [];

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[15px] text-omr-lead">Notices the tuition&apos;s students and teachers see in the app. New ones also go out as a push notification.</p>
        <Button onClick={() => setComposing(true)}>Post an announcement</Button>
      </div>
      <ErrorNote message={error} onRetry={reload} />
      <Panel>
        {loading && !data ? (
          <Loading />
        ) : !list.length ? (
          <Empty title="No announcements yet">Post one to reach every batch, or just some.</Empty>
        ) : (
          <ul className="divide-y divide-omr-rule">
            {list.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-4 px-5 py-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold">{a.title}</h3>
                    <Badge tone={a.kind === "schedule" ? "pink" : "plain"}>{a.kind === "schedule" ? "Schedule" : "Update"}</Badge>
                  </div>
                  {a.body ? <p className="mt-1 whitespace-pre-line text-[15px] text-omr-ink/90">{a.body}</p> : null}
                  <p className="mt-1.5 text-xs text-omr-lead">
                    {a.author.name} · {formatDate(a.createdAt)} · {a.allBatches ? "All batches" : a.batches.map((b) => b.name).join(", ")}
                  </p>
                </div>
                <Button variant="quiet" onClick={() => setRemoving(a)}>Delete</Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <ComposeDialog open={composing} onClose={() => setComposing(false)} tuitionId={tuitionId} ownerName={ownerName} batches={batches.data?.batches ?? []} onPosted={reload} />
      <ConfirmDialog
        open={!!removing}
        title="Delete this announcement?"
        confirmLabel="Delete"
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          await adminFetch(`/api/announcements/${removing!.id}`, { method: "DELETE", tuitionId });
          reload();
        }}
      >
        <p>&ldquo;{removing?.title}&rdquo; disappears from everyone&apos;s app. Push notifications already sent can&apos;t be taken back.</p>
      </ConfirmDialog>
    </>
  );
}

function ComposeDialog({ open, onClose, tuitionId, ownerName, batches, onPosted }: { open: boolean; onClose: () => void; tuitionId: string; ownerName: string | null; batches: Batch[]; onPosted: () => void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [kind, setKind] = useState<"update" | "schedule">("update");
  const [audience, setAudience] = useState<"all" | "some">("all");
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [openedFor, setOpenedFor] = useState(false);
  if (open !== openedFor) {
    setOpenedFor(open);
    if (open) {
      setTitle("");
      setBody("");
      setKind("update");
      setAudience("all");
      setBatchIds([]);
      setError(null);
    }
  }

  const post = async () => {
    if (!title.trim()) return setError("Give it a title.");
    if (audience === "some" && !batchIds.length) return setError("Pick at least one batch, or send to all.");
    setBusy(true);
    setError(null);
    try {
      await adminFetch("/api/announcements", { method: "POST", body: { title, body, kind, batchIds: audience === "all" ? [] : batchIds }, tuitionId });
      onPosted();
      onClose();
    } catch (e) {
      setError(errorText(e, "Couldn't post it."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="Post an announcement"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={post} busy={busy}>Post and notify</Button>
        </>
      }
    >
      <Field label="Title" value={title} onChange={setTitle} placeholder="e.g. Test on Sunday at 10" required />
      <TextArea label="Message" value={body} onChange={setBody} rows={5} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Select label="Kind" value={kind} onChange={setKind} options={[{ value: "update", label: "Update" }, { value: "schedule", label: "Schedule change" }]} />
        <Select label="Send to" value={audience} onChange={setAudience} options={[{ value: "all", label: "Every batch" }, { value: "some", label: "Some batches" }]} />
      </div>
      {audience === "some" ? <Checkboxes<string> label="Batches" options={batches.map((b) => ({ value: b.id, label: b.name }))} value={batchIds} onChange={setBatchIds} /> : null}
      <p className="text-xs text-omr-lead">It&apos;s posted under the owner&apos;s name{ownerName ? ` (${ownerName})` : ""} and pushed to the students and teachers it&apos;s for.</p>
      <ErrorNote message={error} />
    </Dialog>
  );
}
