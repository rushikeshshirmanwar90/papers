"use client";

import { PageHeader } from "../../../admin/ui";
import { StudentsTab } from "../../../admin/(console)/tuitions/[id]/students";
import { useOwner } from "../owner";

export default function StudentsPage() {
  const { user, refresh } = useOwner();
  return (
    <>
      <PageHeader title="Students" description="Add students, move them between batches, reset a forgotten password, or turn a login off." />
      <StudentsTab tuitionId="" tuitionName={user?.tuition.name ?? ""} onChanged={refresh} />
    </>
  );
}
