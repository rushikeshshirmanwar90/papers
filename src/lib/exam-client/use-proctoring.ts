"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { INTEGRITY_EVENTS, type IntegrityEvent } from "@shared/integrity";

// Browser proctoring for the web exam (from mgm-test's use-proctoring): it
// reports tab switches, focus loss, leaving fullscreen, blocked copy / paste /
// right-click and blocked shortcuts to the server, and asks for fullscreen.
// Browsers still let a determined student open developer tools from a menu, so
// the shortcuts are a deterrent; every attempt is recorded either way.

export type Violation = { type: IntegrityEvent; violations: number; maxViolations: number; at: number };
type Report = (type: IntegrityEvent, detail?: string) => Promise<{ violations: number; maxViolations: number } | null>;

const THROTTLE_MS = 1500;

type KeyboardLock = { lock?: (keys?: string[]) => Promise<void>; unlock?: () => void };
const keyboardApi = () => (typeof navigator !== "undefined" ? (navigator as unknown as { keyboard?: KeyboardLock }).keyboard : undefined);

/**
 * Keyboard Lock (Chrome and Edge, in fullscreen, over https or on localhost):
 * Escape goes to the page instead of the browser, so a single press no longer
 * leaves fullscreen; holding it still does, and that is recorded.
 */
const lockKeys = () => void keyboardApi()?.lock?.().catch(() => {});

/** Whether this browser can put a page in fullscreen (iPhone Safari can't). */
export const fullscreenSupported = () => typeof document !== "undefined" && Boolean(document.fullscreenEnabled);

/** Asks for fullscreen; must run from a click or key press. */
export async function enterFullscreen() {
  if (!fullscreenSupported()) return;
  try {
    await document.documentElement.requestFullscreen({ navigationUI: "hide" });
  } catch {
    // Dismissed or refused: the page asks again.
  }
  if (document.fullscreenElement) lockKeys();
}

/** Leaves fullscreen once the test is over. */
export function exitFullscreen() {
  keyboardApi()?.unlock?.();
  if (typeof document !== "undefined" && document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

function blockedShortcut(event: KeyboardEvent): IntegrityEvent | null {
  const key = event.key.toLowerCase();
  const mod = event.ctrlKey || event.metaKey;
  if (key === "f12") return "devtools";
  if (mod && event.shiftKey && ["i", "j", "c", "k"].includes(key)) return "devtools";
  if (mod && event.altKey && ["i", "j", "c", "u"].includes(key)) return "devtools";
  if (mod && ["u", "s"].includes(key)) return "devtools";
  if (mod && key === "p") return "print";
  if (key === "printscreen") return "print";
  return null;
}

export function useProctoring({ enabled, report }: { enabled: boolean; report: Report }) {
  const [violation, setViolation] = useState<Violation | null>(null);
  const [fullscreenNeeded, setFullscreenNeeded] = useState(false);
  const [escapeNotice, setEscapeNotice] = useState(0);
  const last = useRef<Partial<Record<IntegrityEvent, number>>>({});
  const reportRef = useRef(report);
  useEffect(() => {
    reportRef.current = report;
  });
  const mustFullscreen = enabled && fullscreenSupported();

  const flag = useCallback(async (type: IntegrityEvent, detail = "", warn = true) => {
    const now = Date.now();
    if (now - (last.current[type] ?? 0) < THROTTLE_MS) return;
    last.current[type] = now;
    const result = await reportRef.current(type, detail).catch(() => null);
    if (warn && result && INTEGRITY_EVENTS[type].violation) setViolation({ type, violations: result.violations, maxViolations: result.maxViolations, at: now });
  }, []);

  const askFullscreen = useCallback(async () => {
    await enterFullscreen();
    setFullscreenNeeded(mustFullscreen && !document.fullscreenElement);
  }, [mustFullscreen]);

  useEffect(() => {
    if (!enabled) {
      setFullscreenNeeded(false);
      return;
    }
    setFullscreenNeeded(mustFullscreen && !document.fullscreenElement);
    if (mustFullscreen && document.fullscreenElement) lockKeys();
    let blurTimer: number | undefined;

    const onVisibility = () => {
      if (document.visibilityState === "hidden") void flag("tab_switch", "Tab hidden");
    };
    // Switching tabs fires blur first, then visibilitychange: wait a moment so it isn't counted twice.
    const onBlur = () => {
      window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        if (document.visibilityState === "visible" && !document.hasFocus()) void flag("focus_lost", "Another window or app took focus");
      }, 400);
    };
    const onFullscreen = () => {
      if (!mustFullscreen) return;
      const inside = Boolean(document.fullscreenElement);
      if (inside) lockKeys();
      setFullscreenNeeded(!inside);
      if (!inside) void flag("fullscreen_exit", "Exited fullscreen");
    };
    const inAnswerBox = (target: EventTarget | null) => target instanceof HTMLInputElement;
    const onCopy = (event: ClipboardEvent) => {
      // Copying one's own typed answer is harmless; question text is not copied.
      if (inAnswerBox(event.target)) return;
      event.preventDefault();
      void flag("copy", event.type === "cut" ? "Cut blocked" : "Copy blocked");
    };
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text") ?? "";
      event.preventDefault();
      event.stopImmediatePropagation();
      void flag("paste", `Blocked paste of ${text.length} characters`);
    };
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      void flag("context_menu", "", false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && mustFullscreen && document.fullscreenElement) {
        // With Keyboard Lock active this press doesn't leave fullscreen: say why.
        event.preventDefault();
        setEscapeNotice(Date.now());
        return;
      }
      const type = blockedShortcut(event);
      if (!type) return;
      event.preventDefault();
      event.stopPropagation();
      void flag(type, `${event.ctrlKey || event.metaKey ? "Ctrl+" : ""}${event.shiftKey ? "Shift+" : ""}${event.altKey ? "Alt+" : ""}${event.key}`);
    };
    const onDragStart = (event: DragEvent) => event.preventDefault();
    const onBeforePrint = () => void flag("print", "Print dialog opened");

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    document.addEventListener("fullscreenchange", onFullscreen);
    window.addEventListener("copy", onCopy, true);
    window.addEventListener("cut", onCopy, true);
    window.addEventListener("paste", onPaste, true);
    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("dragstart", onDragStart, true);
    window.addEventListener("beforeprint", onBeforePrint);
    return () => {
      window.clearTimeout(blurTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("fullscreenchange", onFullscreen);
      window.removeEventListener("copy", onCopy, true);
      window.removeEventListener("cut", onCopy, true);
      window.removeEventListener("paste", onPaste, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("dragstart", onDragStart, true);
      window.removeEventListener("beforeprint", onBeforePrint);
    };
  }, [enabled, mustFullscreen, flag]);

  useEffect(() => {
    if (!escapeNotice) return;
    const timer = window.setTimeout(() => setEscapeNotice(0), 4000);
    return () => window.clearTimeout(timer);
  }, [escapeNotice]);

  return {
    violation,
    dismissViolation: () => setViolation(null),
    fullscreenNeeded: mustFullscreen && fullscreenNeeded,
    enterFullscreen: askFullscreen,
    escapeNotice: Boolean(escapeNotice),
  };
}
