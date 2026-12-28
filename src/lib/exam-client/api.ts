"use client";

import type { AnswerUpdate } from "./answer-saver";
import type { SavedAnswer } from "./answer-sync";
import type { VisibilityPacket } from "./visibility";

// The web exam's calls to the API. Same-origin, with the student's login cookie
// and the header that tells the API to read it (see student-web-session.ts).

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** The visibility client id of this page, sent with saves and submit so a taken-over tab is refused. */
let examClient = "";
export const setExamClient = (id: string) => {
  examClient = id;
};

/**
 * Set when this server passes the test calls on to the live server (development,
 * STUDENT_WEB_LIVE_API): the test routes go through /api/student-web/live, and
 * the proctoring events stay on this page (that server doesn't record them yet).
 */
let liveServer: string | null = null;
export const usingLiveServer = () => liveServer !== null;
const remember = <T extends { liveServer?: string | null }>(answer: T) => {
  liveServer = answer.liveServer ?? null;
  return answer;
};

export async function api<T>(path: string, { method = "GET", body, keepalive = false }: { method?: string; body?: unknown; keepalive?: boolean } = {}): Promise<T> {
  let res: Response;
  const base = liveServer && !path.startsWith("/student-web/") ? "/api/student-web/live" : "/api";
  try {
    res = await fetch(`${base}${path}`, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      keepalive,
      headers: {
        "x-pcmb-student": "1",
        ...(examClient ? { "x-exam-client": examClient } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "No connection. Check your internet and try again.");
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  if (res.status === 401 && typeof window !== "undefined" && !path.startsWith("/student-web/")) {
    window.location.href = `/student/login?next=${encodeURIComponent(window.location.pathname)}`;
  }
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status}).`, data.code);
  return data as T;
}

export const errorText = (e: unknown, fallback = "Something went wrong. Try again.") => (e instanceof Error && e.message ? e.message : fallback);

// ─── Types (as the API sends them; the same as pcmb-paper's student-api.ts) ──

export type TestStatus = "scheduled" | "open" | "closed";
export interface TestAccess { allowed: boolean; request: "pending" | "approved" | "declined" | null; canRequest: boolean }

export interface TestSummary {
  id: string;
  title: string;
  batch: { id: string; name: string };
  teacher: { id: string; name: string };
  subject: string;
  standard: string;
  questionCount: number;
  marksPerQuestion: number;
  negativeMarks: number;
  maxScore: number;
  durationMinutes: number;
  opensAt: string;
  closesAt: string | null;
  lastStartAt: string | null;
  status: TestStatus;
  pendingResolution?: boolean;
  access?: TestAccess;
}

export type StudentTest = TestSummary & { mine: { state: "in-progress" | "suspended" | "submitted"; score: number | null } | null };

export interface TestQuestion {
  index: number;
  subject: string;
  chapter: string;
  topic: string;
  questionText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  answerType: "MCQ" | "Numerical" | string;
  diagramUrls: string[];
  optionDiagramUrls: { A: string[]; B: string[]; C: string[]; D: string[] };
  correctAnswer?: string;
  explanation?: string;
  explanationDiagramUrls?: string[];
}

export interface Attempt {
  id?: string;
  state: "in-progress" | "suspended" | "submitted";
  revision?: number;
  visibilityVerified?: boolean;
  suspendedAt?: string | null;
  remainingMs?: number;
  resumeVersion?: number;
  startedAt: string;
  endedReason?: "violation" | null;
  deadline: string;
  serverTime?: string;
  integrity?: { violations: number; maxViolations: number; flags: Record<string, number> } | null;
  answers: { index: number; selected: string | null; correct: boolean | null; version?: number }[];
  result: { score?: number; maxScore?: number; correct?: number; wrong?: number; skipped?: number; timeTakenSeconds?: number; submittedAt: string } | null;
}

export interface TestAnalytics {
  rank: number;
  ranked: number;
  percentage: number | null;
  accuracy: number | null;
  unanswered: number;
  negativeDeducted: number;
  topics?: { label: string; subject: string; questions: number; correct: number; incorrect: number; unanswered: number; accuracy: number | null; classified: boolean }[];
}

export interface StudentUser { id: string; name: string; email: string; tuition: { id: string; name: string } }

type WithQuestions = { attempt: Attempt; questions?: TestQuestion[] };

export const examApi = {
  me: () => api<{ user: StudentUser; liveServer?: string | null }>("/student-web/session").then(remember),
  login: (email: string, password: string) => api<{ user: StudentUser; liveServer?: string | null }>("/student-web/session", { method: "POST", body: { email, password } }).then(remember),
  logout: () => api("/student-web/session", { method: "DELETE" }),
  tests: () => api<{ tests: StudentTest[] }>("/tests?upcoming=1").then((r) => r.tests),
  test: (id: string) => api<{ test: TestSummary; access?: TestAccess; attempt: Attempt | null; questions: TestQuestion[]; analytics?: TestAnalytics | null }>(`/tests/${id}`),
  requestAccess: (id: string) => api(`/tests/${id}/access`, { method: "POST", body: { action: "request" } }),
  start: (id: string) => api<{ attempt: Attempt; questions: TestQuestion[] }>(`/tests/${id}/start`, { method: "POST", body: { visibility: true, answerVersions: true } }),
  status: (id: string) => api<{ attempt: Attempt | null; questions?: TestQuestion[] }>(`/tests/${id}/status`),
  visibility: (id: string, packet: VisibilityPacket) => api<WithQuestions>(`/tests/${id}/visibility`, { method: "POST", body: packet }),
  saveAnswers: (id: string, answers: AnswerUpdate[], resumeVersion = 0) => api<{ saved: number; answers: SavedAnswer[] }>(`/tests/${id}/answers`, { method: "PUT", body: { answers, resumeVersion } }),
  submit: (id: string, answers: AnswerUpdate[], resumeVersion = 0) => api<{ attempt: Attempt; questions: TestQuestion[] }>(`/tests/${id}/submit`, { method: "POST", body: { answers, resumeVersion } }),
  event: (id: string, body: { type: string; detail?: string; tab?: string; resumeVersion?: number }) => api<WithQuestions>(`/tests/${id}/events`, { method: "POST", body }),
};
