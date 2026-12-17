"use client";

import { PageHeader } from "../../../admin/ui";
import { TeachersTab } from "../../../admin/(console)/tuitions/[id]/teachers";
import { useOwner } from "../owner";

export default function TeachersPage() {
  const { user, refresh } = useOwner();
  return (
    <>
      <PageHeader title="Teachers" description="Add teachers and their subjects. Assign them to batches from Batches." />
      <TeachersTab tuitionId="" tuitionName={user?.tuition.name ?? ""} onChanged={refresh} />
    </>
  );
}
