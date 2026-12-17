// The test list as GET /api/tests returns it to the tuition (summaries only).

export type TestStatus = "scheduled" | "open" | "closed";

export interface TestSummary {
  id: string;
  title: string;
  subject: string;
  standard: string | null;
  batch: { id: string; name: string };
  batches?: { id: string; name: string }[];
  teacher: { id: string; name: string };
  maxScore: number;
  durationMinutes: number;
  opensAt: string;
  closesAt: string | null;
  status: TestStatus;
  started: number;
  submitted: number;
  batchStudents: number;
  averageScore: number | null;
}

export const STATUS_LABEL: Record<TestStatus, string> = { scheduled: "Scheduled", open: "Open now", closed: "Closed" };
