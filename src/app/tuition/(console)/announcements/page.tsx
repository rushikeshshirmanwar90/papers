"use client";

import { PageHeader } from "../../../admin/ui";
import { AnnouncementsTab } from "../../../admin/(console)/tuitions/[id]/announcements";
import { useOwner } from "../owner";

export default function AnnouncementsPage() {
  const { user } = useOwner();
  return (
    <>
      <PageHeader title="Announcements" description="Send a notice to every batch or to chosen ones. Students and teachers see it in the app." />
      <AnnouncementsTab tuitionId="" ownerName={user?.name ?? null} />
    </>
  );
}
