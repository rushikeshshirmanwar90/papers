"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, examApi, setExamClient, type Attempt, type TestQuestion } from "./api";
import { loadVisibility, saveVisibility } from "./draft";
import { createExamVisibility, HEARTBEAT_RETRY_MS } from "./visibility";

/**
 * The app's visibility heartbeat (visibility.ts, the same protocol and server
 * rules), driven by the browser: the tab being hidden or the page closing is
 * "app-background" (away longer than 10 s pauses the test for a teacher
 * decision); another window taking focus while the exam still shows is
 * "focus-loss" (recorded, never a pause by itself). Answering is held while
 * either lasts and until the server has heard from this page.
 *
 * `generation`: bumping it starts over with a new client id, which takes the
 * test back from another tab or device ("Continue here").
 */
export function useExamVisibility({ userId, testId, attempt, skew, generation, onStatus, onLoss, onTaken }: {
  userId: string;
  testId: string;
  attempt: Attempt;
  skew: React.MutableRefObject<number>;
  generation: number;
  onStatus: (attempt: Attempt, questions?: TestQuestion[]) => void;
  onLoss: () => void;
  onTaken: () => void;
}) {
  const [blocked, setBlocked] = useState(true);
  const controller = useRef<ReturnType<typeof createExamVisibility<Attempt>> | null>(null);
  const callbacks = useRef({ onStatus, onLoss, onTaken });
  useEffect(() => {
    callbacks.current = { onStatus, onLoss, onTaken };
  }, [onStatus, onLoss, onTaken]);

  useEffect(() => {
    const tracker = createExamVisibility<Attempt>({
      startedAt: attempt.startedAt,
      resumeVersion: attempt.resumeVersion ?? 0,
      recovered: loadVisibility(userId, testId),
      now: () => Date.now() + skew.current,
      clockSkew: () => skew.current,
      persist: (record) => saveVisibility(userId, testId, record),
      onBlocked: setBlocked,
      send: async (packet) => {
        try {
          const response = await examApi.visibility(testId, packet);
          callbacks.current.onStatus(response.attempt, response.questions);
          return response.attempt;
        } catch (error) {
          if (error instanceof ApiError && error.code === "session_taken") {
            tracker.dispose();
            callbacks.current.onTaken();
          }
          throw error;
        }
      },
      onStatus: () => {},
      onLoss: () => callbacks.current.onLoss(),
    });
    controller.current = tracker;
    setExamClient(tracker.snapshot().clientId);

    const onVisibility = () => (document.visibilityState === "hidden" ? tracker.lose("page", "app-background") : tracker.gain("page"));
    const onPageHide = () => tracker.lose("page", "app-background");
    const onBlur = () => {
      // Hiding the tab also blurs the window: that is reported as the tab, not as focus.
      window.setTimeout(() => {
        if (document.visibilityState === "visible" && !document.hasFocus()) tracker.lose("focus", "focus-loss");
      }, 300);
    };
    const onFocus = () => tracker.gain("focus");
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    if (document.visibilityState === "hidden") tracker.lose("page", "app-background");
    else if (!document.hasFocus()) tracker.lose("focus", "focus-loss");

    const timer = window.setInterval(() => void tracker.tick(), HEARTBEAT_RETRY_MS);
    void tracker.flush();
    return () => {
      tracker.dispose();
      controller.current = null;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
    // The controller keeps generations and callbacks current without remounting; `generation` starts a new client.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, testId, attempt.startedAt, skew, generation]);

  const { state: attemptState, resumeVersion } = attempt;
  useEffect(() => {
    controller.current?.accept({ state: attemptState, resumeVersion });
    if (attemptState === "in-progress") void controller.current?.flush();
  }, [attemptState, resumeVersion]);

  const visible = useCallback(() => controller.current?.visible() ?? false, []);
  const canAnswer = useCallback(() => controller.current?.canAnswer() ?? false, []);
  const heardRecently = useCallback(() => controller.current?.heardRecently() ?? false, []);
  return { blocked, visible, canAnswer, heardRecently };
}
