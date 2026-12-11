export const VISIBILITY_GRACE_MS = 10_000;
/**
 * A phone counts as seen (visibilityVerified) this long after its last heartbeat:
 * longer than the app's heartbeat (10 s since 2026-12; 2 s before), so the time
 * between two of them isn't taken for a lost phone. Leaving the app is judged on
 * the phone's own times against VISIBILITY_GRACE_MS, not on this.
 */
export const VISIBILITY_SEEN_MS = 25_000;

/**
 * Exam requests that would change nothing skip the test's room lock: a plain
 * "still here" heartbeat is one conditional update, and reading an attempt
 * locks only when its time is up or an interruption has outlasted the grace.
 * Anything else takes the locked path as before. EXAM_FASTPATH=false turns
 * it off (no new image needed).
 */
export const examFastPath = () => process.env.EXAM_FASTPATH !== 'false';
