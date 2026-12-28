"use client";

import type { AnswerUpdate } from "./answer-saver";
import { decodeVisibility, type VisibilityRecord } from "./visibility";

// What the browser keeps about a test in progress (localStorage), so a reload,
// a crash or a closed tab loses nothing: review marks, where the student was,
// answers the server hasn't confirmed, and the visibility record the app also
// keeps (an interval away that was never reported is reported on reopening).
// Keyed by student and test; a draft from an older attempt is ignored.

export interface Draft {
  startedAt: string;
  marks: number[];
  pending: AnswerUpdate[];
  current?: number;
  visited?: number[];
}

const draftKey = (userId: string, testId: string) => `pcmb-exam-draft:${userId}:${testId}`;
const visibilityKey = (userId: string, testId: string) => `pcmb-exam-visibility:${userId}:${testId}`;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage full or blocked: the server still has every confirmed answer.
  }
}

export function loadDraft(userId: string, testId: string, startedAt: string): Draft | null {
  try {
    const draft = JSON.parse(read(draftKey(userId, testId)) ?? "null") as Draft | null;
    if (!draft || draft.startedAt !== startedAt || !Array.isArray(draft.marks) || !Array.isArray(draft.pending)) return null;
    return draft;
  } catch {
    return null;
  }
}
export const saveDraft = (userId: string, testId: string, draft: Draft) => write(draftKey(userId, testId), JSON.stringify(draft));
export const clearDraft = (userId: string, testId: string) => {
  write(draftKey(userId, testId), null);
  write(visibilityKey(userId, testId), null);
};

export const loadVisibility = (userId: string, testId: string): VisibilityRecord | null => decodeVisibility(read(visibilityKey(userId, testId)));
export const saveVisibility = (userId: string, testId: string, record: VisibilityRecord) => write(visibilityKey(userId, testId), JSON.stringify(record));

/** This browser tab's id for a test: survives a reload (sessionStorage), not a new tab or device. */
export function tabId(testId: string) {
  const key = `pcmb-exam-tab:${testId}`;
  try {
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const fresh = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    sessionStorage.setItem(key, fresh);
    return fresh;
  } catch {
    return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }
}
