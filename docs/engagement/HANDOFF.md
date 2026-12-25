# Engagement handoff: syllabus order, XP v2, difficulty, leagues, Learn & check

For the team: what was built in December 2026 across `papers` (server) and `pcmb-paper` (app), how to
switch each part on, what state it is in now, and what is worth doing next.

- The design and every number (with the reasoning and the simulations) are in
  [`XP_LEVELS_LEADERBOARD_PLAN.md`](XP_LEVELS_LEADERBOARD_PLAN.md) in this folder.
- The app side has a shorter guide: `pcmb-paper/docs/engagement-handoff.md`.
- Everything merged to `main` on 2026-12-25 from `feature/integrate-syllabus`.

**Safe by default.** The new XP rules and difficulty calibration are **off** until someone switches them
on. Leaderboards are **on**, and a tuition can switch them off. Tuitions on the old rules (v1) behave
exactly as before; the old engagement tests prove it.

---

## 1. What was built

### 1.1 Syllabus in NCERT teaching order (not A→Z)

| | |
|---|---|
| **Why** | Chapters and topics were sorted alphabetically. Tuitions teach in the book's order. |
| **How** | `src/lib/syllabus-order.json` holds every class and subject's chapters in NCERT chapter order, and each chapter's topics in the order of the NCERT section that teaches them (with the section number, e.g. `"2.4"`). It was made by a local Ollama model matching every topic to its NCERT section, then **every chapter was checked by hand**: 148 of 1,126 answers corrected. |
| **Code** | `src/lib/syllabus-order.ts`: `compareChapters`, `compareTopics`, `compareInSyllabus` (any class/subject, and it accepts AI learning's `"11"`/`"12"` and Botany/Zoology), `ncertSection`. |
| **Used by** | `syllabusFor()` (Syllabus tab, batch progress, roadmap, PYQ practice tree, weightage), `/api/filters`, AI learning ranking ties (`companion.mjs`, `intelligence.mjs`), Quest AI test topics (`test-insights.ts`). The app's bundled `src/data/syllabus.json` is in the same order. |
| **Rules** | Topics NCERT doesn't teach (dropped from the current books, or JEE extras) go after the topics Vedclasses teaches before them. "Mix Examples" always last. Names the file doesn't know (new uploads) go after the known ones, A→Z. |
| **Rebuilding** | The Ollama scripts, the hand corrections and the NCERT data live outside the repos (on Vaibhav's machine: `scripts/ncert-topic-order-*.mts`, `scripts/ncert-topic-order-overrides.json`, `data/ncert/`), because the NCERT PDFs and text must not be committed. To add a few new topics by hand, edit `syllabus-order.json` directly: `topics["11th|Physics|<chapter>"]` is an ordered list of `[topic, section]`. |

### 1.2 XP and levels v2 (per tuition)

| What | v1 (default) | v2 |
|---|---|---|
| Practice, right first try | 10 × (Easy 1, Medium 1.5, Hard 2) | Easy 10 · Medium 16 · Hard 24 |
| …at higher levels | same | Easy and Medium pay less (Easy 80% from L11, 60% from L21, 40% from L31; Medium 90% / 75%). **Hard always full** |
| Wrong first try | 2 | 2 · 3 · 4 |
| Mistake fixed | 15 | 10 · 15 · 20 |
| Self-assessment | 3 per attempted question, max 120 | 2 · 3 · 4 by difficulty, max 120 |
| Test finished | 80 | 80 |
| Learn & check (§1.5) | none | +15 |
| Practice cap per day | 400 | **300** (keeps the most active student within 3× the median weekly XP: `tests/xp-balance.test.ts`) |
| Guess guard | — | a Medium/Hard answer < 5 s after the previous one pays at most the Easy amount |
| Levels | 50·L·(L−1) XP (L10 = 4,500) | fast start, long road: L5 = 350, L10 = 1,350, L20 = 6,600, L30 = 17,975, L50 = 77,475 |
| Titles | — | Atom (1) · Molecule (5) · Compound (10) · Catalyst (15) · Reactor (20) · Quantum (30) · Nova (40) · Supernova (50, ★ every 10 levels from 60) |

- **Code:** `src/lib/engagement/config.ts` (`ENGAGEMENT_V2`, `levelFactorOf`, `earnTable`),
  `levels.ts` (`levelsFor(version)`, `titleOf`, `nextTitleOf`), `rules.ts` (`firstTryXp`, `mistakeFixedXp`),
  `award.ts` (one award engine for both versions).
- **Ledger:** every `XpEvent` now stores `rulesVersion` and `breakdown` (difficulty, level, level factor,
  guards, cap), so any award can be explained and the numbers can be tuned against real data.
- **Responses** (additive only): `levelUp {from, to, title}`, `breakdown`. The snapshot has `xp.title`
  and `earn` (what each action pays at the student's level, and the next title).
- **Switching a tuition** (no level ever goes down; stored levels are recomputed):
  ```
  cd papers
  node node_modules/tsx/dist/cli.mjs scripts/engagement-rules-v2.mts --tuition <id>                         # dry run, counts only
  node node_modules/tsx/dist/cli.mjs scripts/engagement-rules-v2.mts --tuition <id> --apply --confirm-db pcmb
  node node_modules/tsx/dist/cli.mjs scripts/engagement-rules-v2.mts --tuition <id> --rollback --confirm-db pcmb
  ```
  `MONGODB_URI` (and `MONGODB_DB=pcmb`) must be set in the shell; the script never prints them.

### 1.3 Question difficulty from students' answers (off until reviewed)

- Each bank question gets an "effective difficulty" from **first-try** answers: practice first tries (from the
  XP ledger), self-assessments and tests, all tuitions together.
- MCQ guessing is taken out (`(right − ¼·n) / ¾`), the rate is smoothed toward the bank's label (the label is
  worth 20 answers), bands Easy ≥ 0.65 · Medium · Hard < 0.40 with ±0.05 hysteresis, and below **30 answers**
  the label stays.
- Stored as `Question.calibration`; the label `difficulty` never changes. XP v2 tuitions pay by it; v1 keeps the label.
- **Code:** `src/lib/difficulty/` (`calibrate.ts`, `evidence.ts`, `run.ts`, `jobs.ts`).
- **Report (read-only):** `node node_modules/tsx/dist/cli.mjs scripts/difficulty-report.mts` → counts by subject
  and a `moved.csv` (question ids, chapter/topic, rates; no student data) outside the repo.
- **Switch on:** `DIFFICULTY_CALIBRATION=true` on the worker (`xp` queue, nightly 02:30 IST,
  `DIFFICULTY_CALIBRATION_CRON` to change). Setting it off removes the schedule. Both are in `infra.env.example`.

### 1.4 Weekly leaderboards (on by default)

| Board | Who |
|---|---|
| **My batch** | the student's batch |
| **Class & exam** ("11th NEET") | every student of the tuition with the same program + class + the batch's academic year, across batches |

- **Score:** XP earned Monday 00:00 → Sunday 23:59 IST. XP earned 00:00–05:00 IST counts for levels but not
  for the league.
- **Students see** the top 10 + themselves, with name, level and weekly XP. **Never marks.** The board shows
  from 4 visible students. Ties go to whoever got there first.
- **Hide:** `PATCH /api/engagement/me { leagueHidden }`. A hidden student still sees their own rank;
  teachers still see them.
- **Teachers** (`GET /api/teacher/league?batchId=…&board=batch|cohort[&week=last]`) see everyone, hidden
  students marked, plus `activity`: practised this week, batch XP, hidden count and the **names of students
  with no XP** ("quiet").
- **Data:** `LeagueScore` (one row per week, board, student), filled inside `award()`.
- **Code:** `src/lib/engagement/league.ts`, `src/app/api/league`, `src/app/api/teacher/league`.
- **Tuition switch:** `Tuition.engagement.leagues = false` hides the boards.
- **Backfill a week from the ledger** (idempotent):
  `node node_modules/tsx/dist/cli.mjs scripts/league-backfill.mts --week 2026-W52 --apply --confirm-db pcmb`.
- **Deletion:** account and tuition deletion remove `LeagueScore` (and `LearnCheck`) rows.

### 1.5 Learn & check (XP for checking what you read)

- Opening a page earns nothing.
- When a student opens a topic's AI explanation, a `LearnCheck` is recorded for that IST day.
- Practice answers sent with the topic's Learn page id (`learningCell`) then count. The **3rd distinct**
  answer that day earns **+15 once** (v2 tuitions), right or wrong.
- **Code:** `src/lib/engagement/learn-check.ts`; the hook is in `src/lib/ai-learning/handler.ts`; `POST /api/pyq/answer` accepts `learningCell`.

### 1.6 App screens (pcmb-paper)

| Screen | What it does |
|---|---|
| **Home** | progress header (streak, goal, level + title). Under it, while today's goal is open, "40 XP to go today · How to earn". Tapping either opens **"Your progress"**: today's goal and what's left ("about 3 Medium PYQs"), one main button (Continue what's unfinished, else Practise PYQs; goodnight instead after 11 PM IST), **Ways to earn XP** (Practise PYQs, study plan, syllabus, tests, each one tap away with the server's numbers), the level in one card, the league, and **How XP is counted** folded (the full table at your level). **League card** below "Next up": a rank chip, what's next, a bar; last week's result on Mondays |
| **League** (`/league`) | "Your spot" (rank, weekly XP, bar to the next rank, **Practise to climb**), the board with initials, levels, gold/silver/bronze medals, "You" pinned below the top 10, a hide row, "How the league works" |
| **Practice** | the XP card lists Hard / Medium / Easy separately and says when a difficulty pays less at your level; "Learn & check: 2 of 3" → "+15 XP" |
| **Level-up** | the banner names a new title ("You’re now Lv 5 · New title: Molecule") |
| **Teacher batch → League tab** (and the tuition's Batch details → League) | tiles (practised, batch XP, hidden), a **Quiet this week** card with names, then the board |

The visual check was done on the Android emulator against a local server (`npm run dev:local`).

---

## 2. Current state (2026-12-25)

| Thing | State |
|---|---|
| Server | The live server must be **deployed from `main`** for any of this to reach students. Until then, levels shown in the app are still v1 |
| App | Needs a new **EAS build or `eas update`** for the League screen, progress sheet, titles and teacher tab |
| XP v2 | Switched on for **one test tuition ("Devane classes")** to try it. All other tuitions are on v1 |
| Calibration | **Off.** The first report found 1,356 first-try answers over 1,129 questions, at most 10 on any one question: far below the 30 needed. Run the report again after a few weeks of real use |
| Leaderboards | On (default). Empty until students earn XP after the deploy; run the backfill for the current week if wanted |
| Server address | The app points at `https://quest.devaneclasses.tech` (`pcmb-paper/src/lib/config.ts`) |

---

## 3. Tests

- **papers:** `npm test` (new: `tests/xp-v2.test.ts`, `xp-balance.test.ts`, `difficulty-calibration.test.ts`,
  `league.test.ts`, `learn-check.test.ts`, `syllabus-order.test.ts`). Pre-existing failures, not from this
  work: `pdf-figure-sources` (one case) and the three joining-code tests.
- **pcmb-paper:** `node --experimental-strip-types --test tests/*.test.mjs`, `npx tsc --noEmit`,
  `npx expo lint`. One pre-existing failure: `create-test-flow` ("two full-screen routes share one draft").
- If many tests fail with "Instance failed to start within 10000ms", the machine is busy (emulator, servers):
  rerun those files alone.

---

## 4. Known issues

- **Local Android native build** (`npx expo run:android`) fails at the C++ link step on Windows when the
  Android SDK path has a space. Expo Go works (the app's native modules are optional). Use EAS builds, or
  move the SDK to a path without spaces.
- **The web build** can't call the API from another origin (the API sends no CORS headers). Fine for the
  phone app; only matters if the web build is used for real.
- **XP v1 entries** with 0 XP can't tell the speed guard from the daily cap, so calibration leaves them out.
- **Not built yet:** the nightly check that `StudentEngagement.totalXp` equals the ledger sum; a top-3 weekly
  badge (there is no badge system yet).

---

## 5. What can be done next

In suggested order. Most of these are already designed in `pcmb-paper/.claude/skills/pcmb-student-engagement/references/features.md`.

1. **Ship what is built:** deploy `main`, EAS update the app, watch the test tuition for 1–2 weeks, then
   switch more tuitions to v2.
2. **Today's 5 (F2):** 5 questions a day (~6 min) from weak topics, this week's class topics and due
   revisions. Uses the NCERT order and (later) calibrated difficulty.
3. **Mistakes notebook + spaced revision (F3):** wrong answers come back at 1 · 3 · 7 · 21 days.
   "Mistake fixed" XP already exists.
4. **Student guide** (`student-plane.md` Steps 1–2): 3 tasks a day. Its `order` must come from
   `compareInSyllabus`. The plan-task XP bonus (+20 per task, +30 for all) is designed but not built.
5. **Parent weekly report:** practice done, tests, improvement; with consent. The strongest reason for a
   tuition to pay.
6. **Teacher tools (F8):** batch challenges and shout-outs (the "Quiet this week" list is the starting point).
7. **Difficulty chips for students:** show the calibrated difficulty in practice and the self-assessment
   mix, once calibration is on.
8. **Exam countdown + expected marks (F5):** needs a real exam date set by the tuition.
9. **Later:** badges (F6), duels and squads (F9, F10); Hindi/Marathi; crash reporting and learning metrics.
