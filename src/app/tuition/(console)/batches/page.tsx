"use client";

import { PageHeader } from "../../../admin/ui";
import { BatchesTab } from "../../../admin/(console)/tuitions/[id]/batches";
import { useOwner } from "../owner";

export default function BatchesPage() {
  const { refresh } = useOwner();
  return (
    <>
      <PageHeader title="Batches" description="Create batches, assign a teacher to each subject, and share a batch's joining code with students." />
      <BatchesTab tuitionId="" onChanged={refresh} />
    </>
  );
}
