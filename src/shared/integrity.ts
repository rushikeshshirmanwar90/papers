// Browser proctoring signals for the student web exam, shared by the server
// (which records and counts them) and the exam page (which reports them and
// explains them to the student). The phone app reports none of these: it has
// its own rules (screen capture blocked, leaving the app pauses the test).

export const INTEGRITY_EVENTS = {
  tab_switch: { label: "Tab switched", short: "Tab", weight: 2, violation: true, help: "Left the exam tab or minimised the browser." },
  focus_lost: { label: "Window focus lost", short: "Focus", weight: 1, violation: true, help: "Clicked into another app or window while the exam was showing." },
  fullscreen_exit: { label: "Left fullscreen", short: "Fullscreen", weight: 2, violation: true, help: "Exited fullscreen mode." },
  paste: { label: "Paste blocked", short: "Paste", weight: 2, violation: true, help: "Tried to paste text into the exam." },
  copy: { label: "Copy blocked", short: "Copy", weight: 1, violation: false, help: "Tried to copy question text." },
  context_menu: { label: "Right-click blocked", short: "Right-click", weight: 0.5, violation: false, help: "Opened the right-click menu." },
  devtools: { label: "Developer tools shortcut", short: "DevTools", weight: 2, violation: true, help: "Pressed a developer-tools, view-source or save shortcut." },
  print: { label: "Print / screenshot shortcut", short: "Print", weight: 1, violation: false, help: "Tried to print the page or pressed a screenshot key." },
  multiple_sessions: { label: "Opened in another tab or device", short: "Multi-session", weight: 3, violation: true, help: "The same test was opened in a second tab, window or device." },
  ip_change: { label: "Network changed", short: "IP change", weight: 1, violation: false, help: "Carried on the test from a different network address." },
} as const;

export type IntegrityEvent = keyof typeof INTEGRITY_EVENTS;
export const INTEGRITY_EVENT_TYPES = Object.keys(INTEGRITY_EVENTS) as IntegrityEvent[];
export type IntegrityFlags = Partial<Record<IntegrityEvent, number>>;

/**
 * Violations (events marked `violation`) allowed before the attempt is paused
 * for a teacher decision, counted since the attempt last started or was
 * resumed. The same for every test for now.
 */
export const MAX_VIOLATIONS = 5;

/** Events the browser may report; the server adds multiple_sessions and ip_change itself. */
export const REPORTABLE_EVENTS: readonly IntegrityEvent[] = ["tab_switch", "focus_lost", "fullscreen_exit", "paste", "copy", "context_menu", "devtools", "print"];

export function isIntegrityEvent(value: unknown): value is IntegrityEvent {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(INTEGRITY_EVENTS, value);
}

/** Every violation counted, across the whole attempt. */
export function violationCount(flags: IntegrityFlags | null | undefined) {
  return INTEGRITY_EVENT_TYPES.reduce((sum, type) => sum + (INTEGRITY_EVENTS[type].violation ? flags?.[type] ?? 0 : 0), 0);
}

export type RiskLevel = "clean" | "low" | "medium" | "high";

/** A weighted score of every signal, as a level a teacher can scan. */
export function riskOf(flags: IntegrityFlags | null | undefined): { score: number; level: RiskLevel } {
  const score = INTEGRITY_EVENT_TYPES.reduce((sum, type) => sum + INTEGRITY_EVENTS[type].weight * (flags?.[type] ?? 0), 0);
  const level: RiskLevel = score === 0 ? "clean" : score < 3 ? "low" : score < 8 ? "medium" : "high";
  return { score: Math.round(score * 10) / 10, level };
}

export const RISK_LABELS: Record<RiskLevel, string> = { clean: "No flags", low: "Low risk", medium: "Suspicious", high: "High risk" };

/** Only known event types with positive whole counts. */
export function cleanFlags(raw: unknown): IntegrityFlags {
  const source = raw instanceof Map ? Object.fromEntries(raw) : ((raw as Record<string, unknown> | null) ?? {});
  const out: IntegrityFlags = {};
  for (const type of INTEGRITY_EVENT_TYPES) {
    const n = Number(source[type] ?? 0);
    if (Number.isFinite(n) && n > 0) out[type] = Math.floor(n);
  }
  return out;
}

/** What the exam page is told: violations in the current window (since the start or the last resume) against the limit. */
export function integritySummary(integrity: { flags?: unknown; window?: { resumeVersion?: number; violations?: number } | null } | null | undefined, resumeVersion: number) {
  const window = integrity?.window;
  return {
    violations: window && (window.resumeVersion ?? 0) === resumeVersion ? window.violations ?? 0 : 0,
    maxViolations: MAX_VIOLATIONS,
    flags: cleanFlags(integrity?.flags),
  };
}
