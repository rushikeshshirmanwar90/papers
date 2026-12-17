"use client";

import { PageHeader } from "../../../admin/ui";
import { RequestsTab } from "../../../admin/(console)/tuitions/[id]/requests";
import { useOwner } from "../owner";

export default function RequestsPage() {
  const { refresh } = useOwner();
  return (
    <>
      <PageHeader title="Requests" description="Students asking to join a batch, students waiting for one, and teachers asking to join. Approve or reject them here." />
      <RequestsTab tuitionId="" onChanged={refresh} />
    </>
  );
}
