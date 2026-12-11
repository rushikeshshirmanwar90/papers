export const VISIBILITY_GRACE_MS = 10_000;

/**
 * Exam requests that would change nothing skip the test's room lock: a plain
 * "still here" heartbeat is one conditional update, and reading an attempt
 * locks only when its time is up or an interruption has outlasted the grace.
 * Anything else takes the locked path as before. EXAM_FASTPATH=false turns
 * it off (no new image needed).
 */
export const examFastPath = () => process.env.EXAM_FASTPATH !== 'false';
