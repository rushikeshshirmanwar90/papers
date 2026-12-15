import type { Db } from "mongodb";
import { HttpError } from "@/lib/http";
import { liveLoad, shouldPauseHeavy } from "@/lib/infra/live-load";
import { SUBJECTS_BY_TRACK, type SchoolSubject } from "@/lib/school";
import { bankNodeId, type Program } from "@/lib/syllabus-mapping/build";
import { syllabusFor, type SyllabusChapter } from "@/lib/syllabus";
import { EXPLAIN_MODES, type ExplainMode } from "./explain";
import { explainCellForJob, nodeOfCell } from "./explain-cell";

// Explains every topic of the syllabus ahead of time (src/worker/explain-all.ts runs it), so a
// student's "Explain" is answered from the store at once instead of waiting on the model.
//
// Every topic goes through explainCellForJob, the path the app and the ai worker use, so what
// it stores has exactly the id the app looks up. Explanations are level-neutral: the app looks
// for the student's level first and then the neutral one, so one serves every level.
// Already-stored topics are skipped, so a run that stops can simply be started again.

export const PROGRAMS: readonly Program[] = ["JEE", "NEET"];

export type Topic = { cell: string; program: Program; subject: SchoolSubject; standard: string; chapter: string; topic: string; questions: number };

/** One subject's topics as the app names them (learning-node.ts nodeId): a chapter with no named topics is one topic. */
export function topicsOf(program: Program, subject: SchoolSubject, chapters: SyllabusChapter[]): Topic[] {
  return chapters.flatMap((c) =>
    (c.topics.length ? c.topics : [""]).map((topic) => ({
      cell: bankNodeId(program, subject, c.standard, c.chapter, topic),
      program, subject, standard: c.standard, chapter: c.chapter, topic, questions: c.questionCount,
    }))
  );
}

/** Every topic of both programs that the app can explain, most-practised chapters first. */
export async function allTopics(filter: { program?: Program; subject?: string } = {}): Promise<Topic[]> {
  const out = new Map<string, Topic>();
  for (const program of PROGRAMS) {
    if (filter.program && filter.program !== program) continue;
    for (const subject of SUBJECTS_BY_TRACK[program]) {
      if (filter.subject && filter.subject !== subject) continue;
      for (const t of topicsOf(program, subject, await syllabusFor(subject))) {
        try {
          nodeOfCell(t.cell); // the same check the app makes; a topic it refuses is never asked for
          out.set(t.cell, t);
        } catch { /* outside the syllabus */ }
      }
    }
  }
  return [...out.values()].sort((a, b) => b.questions - a.questions || a.cell.localeCompare(b.cell));
}

export function readModes(raw: string | undefined): ExplainMode[] {
  const modes = (raw || EXPLAIN_MODES.join(",")).split(",").map((m) => m.trim()).filter(Boolean);
  for (const m of modes) if (!EXPLAIN_MODES.includes(m as ExplainMode)) throw new Error(`Unknown mode "${m}": use ${EXPLAIN_MODES.join(", ")}.`);
  return [...new Set(modes)] as ExplainMode[];
}

/**
 * What to do after a failed topic. A 4xx never succeeds (no topic, refused): skip it. A 503 with the
 * model unreachable: wait for it and try the same topic again, however long it takes. Anything else
 * (a reply the model left empty, a database blip): try again a few times, then leave it for the next pass.
 */
export function onFailure(error: unknown, modelReachable: boolean): "skip" | "wait-for-model" | "retry" {
  if (error instanceof HttpError && error.status < 500) return "skip";
  if (error instanceof HttpError && error.status === 503 && !modelReachable) return "wait-for-model";
  return "retry";
}

/** Whether the Ollama server answers at all (not whether a reply would be good). */
export async function modelReachable(fetchImpl: typeof fetch = fetch) {
  try {
    const res = await fetchImpl(new URL("/api/tags", process.env.AI_LEARNING_OLLAMA_URL || "http://127.0.0.1:11434"), { signal: AbortSignal.timeout(10_000) });
    return res.ok;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fmt = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m` : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);
const label = (t: Topic) => `${t.program} ${t.subject} ${t.standard} | ${t.chapter}${t.topic ? ` | ${t.topic}` : ""}`;

/** How many topics are stored per mode, without asking the model. */
export async function status(db: Db, topics: Topic[], modes: ExplainMode[], log = console.log) {
  const result: Record<string, { stored: number; missing: number }> = {};
  for (const mode of modes) {
    let stored = 0;
    for (const t of topics) if (await explainCellForJob(db, t.cell, null, mode, { storeOnly: true }).catch(() => null)) stored++;
    result[mode] = { stored, missing: topics.length - stored };
    log(`[explain-all] ${mode.padEnd(8)} ${stored}/${topics.length} stored, ${topics.length - stored} missing`);
  }
  return result;
}

export type RunOptions = {
  modes: ExplainMode[];
  /** Stop after making this many new explanations (a trial run). */
  limit?: number;
  /** Wait between passes over what failed. */
  passPauseMs?: number;
  /** Tries per topic in one pass before it is left for the next. */
  tries?: number;
  /** Passes over what keeps failing (not counting waits for the model) before giving up on it. */
  passes?: number;
  /** Pause while a live test is on (lib/infra/live-load.ts), as the worker's heavy queues do. */
  respectLiveTests?: boolean;
  stopping?: () => boolean;
  log?: (line: string) => void;
  /** Injected in tests. */
  explainFn?: typeof explainCellForJob;
  reachable?: () => Promise<boolean>;
  wait?: (ms: number) => Promise<void>;
};

/**
 * Explains every topic in every mode, one at a time, until each one is stored or can never be
 * (skipped). Mode by mode, so the simplest explanation of every topic is ready first.
 * Passes repeat over what failed until nothing is left, at most `passes` times: a topic that fails
 * every time is listed at the end instead of being tried forever. A model that is down is waited for.
 */
export async function explainAll(db: Db, topics: Topic[], opts: RunOptions) {
  const { modes, limit = Infinity, passPauseMs = 10 * 60_000, tries = 3, passes = 5, respectLiveTests = true, stopping = () => false, log = console.log } = opts;
  const explainFn = opts.explainFn ?? explainCellForJob;
  const reachable = opts.reachable ?? (() => modelReachable());
  const wait = opts.wait ?? sleep;
  const total = topics.length * modes.length;
  let made = 0, stored = 0, done = 0, secondsSpent = 0;
  const skipped: string[] = [];
  let checkedLiveAt = 0;

  const waitForLiveTests = async () => {
    if (!respectLiveTests) return;
    for (;;) {
      if (Date.now() - checkedLiveAt < 60_000) return;
      const load = await liveLoad().catch(() => null);
      checkedLiveAt = Date.now();
      if (!load || !shouldPauseHeavy(load)) return;
      log(`[explain-all] a test is live (${load.studentsInProgress} students in it, ${load.studentsStartingSoon} starting soon): waiting 5 min`);
      await wait(5 * 60_000);
      checkedLiveAt = 0;
    }
  };

  let todo = modes.flatMap((mode) => topics.map((t) => ({ t, mode })));
  for (let pass = 1; pass <= passes && todo.length && !stopping() && made < limit; pass++) {
    if (pass > 1) {
      log(`[explain-all] pass ${pass}: ${todo.length} topic(s) failed last time; trying them again in ${fmt(Math.round(passPauseMs / 1000))}`);
      await wait(passPauseMs);
    }
    const failed: typeof todo = [];
    for (const { t, mode } of todo) {
      if (stopping() || made >= limit) break;
      // Already stored (by an earlier run, the nightly job or a student): nothing to make.
      if (await explainFn(db, t.cell, null, mode, { storeOnly: true }).catch(() => null)) {
        stored++;
        done++;
        continue;
      }
      let left = tries, ok = false;
      while (!ok && left > 0 && !stopping()) {
        await waitForLiveTests();
        const started = Date.now();
        try {
          const out = await explainFn(db, t.cell, null, mode);
          const seconds = Math.round((Date.now() - started) / 1000);
          made++;
          done++;
          secondsSpent += seconds;
          ok = true;
          const eta = Math.round((secondsSpent / made) * (total - done));
          log(`[explain-all] ${done}/${total} ${mode.padEnd(8)} ok ${String(seconds).padStart(4)}s ${out?.grounded ? "NCERT  " : "general"} ${label(t)}  (made ${made}, about ${fmt(eta)} left)`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const up = await reachable();
          const action = onFailure(error, up);
          if (action === "skip") {
            skipped.push(`${mode} ${label(t)}: ${message}`);
            done++;
            log(`[explain-all] skip ${mode} ${label(t)}: ${message}`);
            break;
          }
          if (action === "wait-for-model") {
            log(`[explain-all] the model at ${process.env.AI_LEARNING_OLLAMA_URL || "(AI_LEARNING_OLLAMA_URL unset)"} is not answering: waiting 2 min, then trying "${t.topic || t.chapter}" again`);
            await wait(2 * 60_000);
            continue; // not counted as a try: the topic itself did nothing wrong
          }
          left--;
          log(`[explain-all] error ${mode} ${label(t)}: ${message}${left ? ` (trying again, ${left} left)` : " (left for the next pass)"}`);
          if (left) await wait(30_000);
        }
      }
      if (!ok && !skipped.some((s) => s.startsWith(`${mode} ${label(t)}:`))) failed.push({ t, mode });
    }
    todo = failed;
  }
  const summary = { topics: topics.length, modes, made, alreadyStored: stored, skipped: skipped.length, remaining: todo.length, stoppedEarly: stopping() || made >= limit };
  log(`[explain-all] finished: ${JSON.stringify(summary)}`);
  for (const s of skipped) log(`[explain-all]   skipped ${s}`);
  for (const { t, mode } of todo) log(`[explain-all]   still missing after ${passes} passes: ${mode} ${label(t)}`);
  return summary;
}
