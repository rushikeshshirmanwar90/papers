> Copied into the repo on 2026-12-25 for the team (the original is in the workspace root). Paths such as
> `D:\TuitionAI-Lab\…`, `scripts/ncert-topic-order-*` and `reports/…` are on Vaibhav's machine, not in this
> repo. What was built and how to use it: [`HANDOFF.md`](HANDOFF.md).

# XP, levels, difficulty and leaderboards — plan (v2)

Status: **decisions taken 2026-12-24: every recommendation in §12 accepted** (Q1 Easy/Medium only · Q2 weekly
only · Q3 Learn & check · Q4 students first · Q5 year in the cohort key · Q6 on with hide · Q7 one tuition
first). **Phases 1–5 built and committed 2026-12-24 on `feature/integrate-syllabus` (not pushed). Left: study-plan
task bonuses (need the student guide), the teachers' League screen in the app, the nightly XP check, student
difficulty chips.** See §13.
Written for `papers` (server) and `pcmb-paper` (app).
Audience: 11th–12th JEE/NEET students at one tuition, their teachers, and the tuition owner.

Read with: `pcmb-paper/.claude/skills/pcmb-student-engagement/references/engagement-system.md` (the original
design; this plan replaces its §2 XP table and §5 levels and builds its §7 league) and `student-psychology.md`
(personas and non-negotiable rules), `papers/student-plane.md` (the student guide on main; §8 below changes
two of its points), `NCERT_TOPIC_ORDER_PROGRESS.md` (the syllabus order this plan uses).

---

## 1. What exists today (verified in code)

| Piece | Where | State |
|---|---|---|
| Award engine: one ledger entry per learning action, idempotent key, per-tuition on/off | `papers/src/lib/engagement/award.ts`, `models/XpEvent.ts` | Built, solid. Keep. |
| XP rules: practice first try 10 × difficulty (Easy 1, Medium 1.5, Hard 2), wrong 2, mistake fixed 15, self-assessment 3/question (max 120), test 80 | `lib/engagement/config.ts`, `rules.ts` | Built |
| Guards: 400 practice XP/day, speed guard (< 4 s, > 3 in a row = 0), late-night XP not in league | `award.ts` | Built |
| Daily goal (50/100/200/300), streak with freezes, exam-day protection | `award.ts`, `streak.ts`, `DailyActivity` | Built |
| Levels: total XP for level L = 50·L·(L−1) | `levels.ts` | Built. Slow start: L5 takes ~8 days, L10 ~35 days |
| App: progress header, XP pop, level bar. Shows only what the server sends | `pcmb-paper/src/engagement/*`, `screens/student/progress-header.tsx` | Built |
| Weekly league | `XpEvent.weekKey`, `league` flag, index `{batchId, weekKey, league}` | **Data only.** No API, no screen |
| Leaderboard across batches | — | **None** |
| Difficulty | `Question.difficulty` Easy/Medium/Hard from the imported bank, default **Medium** when missing | Never checked against how students actually do |
| XP for reading / AI learning | — | None. `student-plane.md` rule 7: "No new XP… Opening a page earns nothing" |
| Daily challenge, badges, titles, personal best | engagement-system.md | Designed, **not built** |

## 2. Principles (unchanged from the original design, they decide every number below)

1. XP rewards **learning actions** (answering, fixing mistakes, finishing tests, completing plan tasks), never
   app opens, scrolling or time in app.
2. **Never marks.** Tests give participation XP; marks and accuracy are never shown to other students.
3. **Fast early, slower later**, with a path to keep growing for the whole two years.
4. **Can't be farmed**: idempotent keys, daily practice cap, speed guard, late-night guard, server decides all XP.
5. **Kind competition**: weekly reset, top 10 + you, hide option, never show the bottom.
6. One config file holds every number (`config.ts`), so tuning needs no logic change.

---

## 3. Difficulty: how Easy / Medium / Hard is decided

**Problem.** The label comes from the source bank, is missing on some questions (then "Medium"), and doesn't
reflect our students. A wrong "Hard" label overpays XP; a wrong "Easy" label underpays a real hard question.

**Proposal: an "effective difficulty" per question, calibrated from first-try answers.**

1. **Evidence:** first-try answers only (practice first tries, self-assessment answers, released test answers),
   all tuitions together (the bank is shared). Exclude answers the speed guard zeroed and teacher/dev accounts.
2. **Guess correction for MCQ** (4 options): `p = (solved − 0.25) / 0.75`, clamped to 0–1. Numerical
   questions have no guessing: `p = solved`.
3. **Smoothing with the label as the prior:** `p̂ = (correct + k·p₀) / (answers + k)`, k = 20, p₀ from the label:
   Easy 0.75, Medium 0.55, Hard 0.35. With few answers the label decides; with many, our students decide.
4. **Bands:** p̂ ≥ 0.65 → Easy · 0.40–0.65 → Medium · < 0.40 → Hard. **Hysteresis**: a question changes band
   only when it is 0.05 past the boundary, so it doesn't flip back and forth.
5. **When:** a nightly worker job (a BullMQ scheduler, like `sweep`) writes
   `Question.calibration = { difficulty, solveRate, answers, at }`. Questions with < 30 answers keep the label.
6. **Used for:** XP, the difficulty chip students see, the practice and self-assessment difficulty mix.
   Teachers' PDF/test builder filter: decision Q4 below.
7. **XP never changes after the fact:** the difficulty used is stored in the ledger entry (`meta.difficulty`).
8. **Later (v2):** per program (JEE vs NEET students solve differently) once a question has ≥ 50 answers in
   each; a "time to solve" signal once answer time is recorded.

Report for review before switching on: how many questions move band, per subject and chapter.

---

## 4. XP per action (v2)

### 4.1 Practice questions: difficulty × level

Base XP for a **first try ever** at a question:

| | Easy | Medium | Hard |
|---|---|---|---|
| Correct | 10 | 16 | 24 |
| Wrong (effort) | 2 | 3 | 4 |

Hard pays 2.4× Easy because it takes ~2–3× the time and is what moves exam marks.

**Level factor ("challenge scaling"), your request:** as the student levels up, the *same kind* of question pays
less, so levels 1–10 come fast and later levels need harder work.

| Student level | Easy | Medium | Hard |
|---|---|---|---|
| 1–10 | 100% | 100% | 100% |
| 11–20 | 80% | 100% | 100% |
| 21–30 | 60% | 90% | 100% |
| 31+ | 40% | 75% | 100% |

Why Hard never shrinks: if every question shrank, a strong student would have no way to keep earning, and the
weekly league would punish the most consistent students. Shrinking only Easy (and later Medium) gives a clear
message: *"You've outgrown easy questions; Hard ones still pay full."* The XP pop says it plainly:
"+6 XP (Easy pays less from level 21; Hard pays full)".

Unchanged: re-answering a question already right = 0; the speed guard; idempotent keys.
New guard: a Medium/Hard answer in under 5 s earns at most the Easy amount (a guess, not a solve).

### 4.2 Other sources (not level-scaled: they reward behaviour, not difficulty)

| Action | XP | Rule |
|---|---|---|
| Mistake fixed (last answer wrong, now right) | Easy 10 · Medium 15 · Hard 20 | Once per question per IST day (today: flat 15) |
| Self-assessment submitted | 2/3/4 per attempted question by difficulty, max 120 | Once per assessment |
| Assigned test submitted | 80 | Participation, never marks (unchanged) |
| Personal best on a released test | +50 | % beats the average of their previous 3 released tests (designed, not built) |
| **Learn & check** (AI learning, §6) | normal practice XP for the 3 check questions + **15** completion bonus | Once per topic per IST day; bonus for answering all 3, right or wrong |
| **Plan task done** (study guide, §8) | +20 per task, +30 when all of today's tasks are done | Once per task; a task is done at 5 answers (student-plane D4) |
| Daily challenge (later) | +40, +20 for 5/5 | Once per day (designed, not built) |

### 4.3 Caps and guards

- **Practice XP cap: 300/day** (today 400). The simulation (§5.3) shows that with the new Hard value, 400–500
  lets the most active student earn ~3.8× the median each week. 350 was enough for the first months but reached
  3.2× after a year (the median student, now higher, earns less on Easy/Medium); 300 keeps it at 2.0× (week 1),
  2.4× (week 14) and 2.7× (week 52), inside the design's "#1 ≤ 3× median" rule (`tests/xp-balance.test.ts`). Bonuses (§4.2) don't count toward the cap but each has its own once-per rule.
- Late night (00:00–05:00 IST): XP counts, league doesn't (unchanged).
- Nothing gamified inside the secure test runner (unchanged).

---

## 5. Levels (v2): fast start, long road

### 5.1 Curve

XP needed to go from level L to L+1:

| Levels | Step | Total to reach |
|---|---|---|
| 1 → 10 | 50, 75, 100 … 250 (+25 each) | L5: 350 · L10: 1,350 |
| 10 → 20 | 300 … 750 (+50 each) | L15: 3,350 · L20: 6,600 |
| 20 → 30 | 800 … 1,475 (+75 each) | L25: 11,350 · L30: 17,975 |
| 30 + | 1,550, then +150 each | L40: 40,225 · L50: 77,475 |

Every new total is **below** today's for the same level, so on switching, **no student loses a level**; most
gain some (today's L5 = 1,000 XP becomes L8). Stored totals don't change, only the level computed from them.

### 5.2 Titles (cosmetic only; each unlocks a frame or accent colour, nothing that affects learning)

| Levels | Title |
|---|---|
| 1–4 | Atom ⚛️ |
| 5–9 | Molecule 🧪 |
| 10–14 | Compound ⚗️ |
| 15–19 | Catalyst 🔥 |
| 20–29 | Reactor ⚡ |
| 30–39 | Quantum 🌀 |
| 40–49 | Nova ✨ |
| 50+ | Supernova 🌟 (a star for every 10 levels after) |

### 5.3 Simulated pacing (730 days, the rules above; script in §11)

| Persona | XP/week (week 1 → week 14) | L5 | L10 | L20 | L30 | After 2 years |
|---|---|---|---|---|---|---|
| Median student (20 q/day, 5 days) | 1,072 → 904 (→ 796 at week 52) | day 2 | day 9 | day 45 | day 133 | L51 |
| Aarav, JEE, ambitious (40 q/day, daily) | 2,180 every week (cap) | day 2 | day 5 | day 22 | day 58 | L73 |
| Sneha, NEET, anxious (15 q/day, easier mix) | 752 → 614 | day 3 | day 14 | day 65 | day 193 | L45 |
| Rohit, inconsistent (10 q/day, 3 days) | 319 → 296 | day 8 | day 29 | day 154 | day 455 | L35 |

Today's curve, for comparison: the median student needs ~35 days for L10 and ~146 for L20.
Aarav ÷ median = 2.0× (week 1), 2.4× (week 14), 2.7× (week 52) (rule: ≤ 3×). Week-14 XP falls a little for students who stay on easy
questions: that is the challenge scaling working.

---

## 6. XP for reading / AI learning: "Learn & check"

**Recommendation: no XP for opening or reading; XP for showing you understood.**

- Opening a page can't be verified: it would be farmed (open, scroll, close) and it breaks the existing rule
  (`student-plane.md` rule 7, psychology doc "fake productivity").
- Instead every AI explanation ends with **"Check yourself: 3 questions"** from the same topic, at the student's
  level (Foundation → Easy-first, Advanced → Medium/Hard). The answers earn normal practice XP (§4.1), and
  answering all 3 earns a **+15 completion bonus** (once per topic per day, right or wrong: effort, not marks).
- "Why was my option wrong?" explanations: no XP for reading; fixing the mistake afterwards already earns
  mistake-fixed XP (§4.2).
- Net effect: reading leads to XP within a minute, but only through answers.

This changes `student-plane.md` rule 7 from "No new XP" to "No XP for opening pages; Learn & check and plan
tasks earn bonuses" — to agree with whoever owns that plan (decision Q3).

---

## 7. Leaderboards

### 7.1 Two boards, both weekly

| Board | Who is on it | Example |
|---|---|---|
| **My batch** | Students of the student's batch | "Batch A · Evening" |
| **My class & exam** | Every student of the tuition with the same **program + class** (and academic year when set), across all batches | "11th NEET · all batches", "12th JEE · all batches" |

No board across different tuitions (privacy; students don't know each other).

### 7.2 Rules (from the psychology doc, all kept)

- **Score:** XP earned Monday 00:00 → Sunday 23:59 IST, all sources, **excluding late-night XP**. One currency:
  the same XP as levels (the level factor already makes veterans earn their place with harder questions).
- **Shown:** top 10 + "you" (rank, XP, "80 XP to #3"). Never the bottom of the board. Ties: whoever got there first.
- **Each row shows:** name, level/title, weekly XP. **Never marks, accuracy or tests.**
- **Hide:** a student can hide from boards (they still see their own rank privately). Default: visible
  (decision Q6).
- **Minimum 4 visible members**, else "Board starts when 4 batchmates join".
- **Monday card:** "Last week: #4 of 23 in 11th NEET · 640 XP (+120 vs your week before)". Top 3: a weekly badge.
- **Teachers** see the full board of their batches and cohort (for shout-outs), including hidden students.
- No promotion/relegation tiers in v1.

### 7.3 Data and API

- New collection `LeagueScore` (one row per student per board per week):
  `{ weekKey, board: "batch" | "cohort", boardKey, tuitionId, studentId, xp, reachedAt }`.
  `boardKey`: batchId for batch; `tuitionId|program|standard|academicYear` for cohort.
  Unique `{weekKey, board, boardKey, studentId}`; index `{weekKey, board, boardKey, xp: -1, reachedAt: 1}`.
- **Written in `award()`**: after the ledger entry, two `$inc` upserts (batch + cohort) when `league` is true.
  Same idempotent key path, so no double counting. `reachedAt` = time of the latest increase (ties).
- Rank of "you" = count of rows with more XP (or equal and earlier) — one indexed count.
- Top 10 cached in `redis-cache` for 60 s (Redis already runs; works without it).
- `GET /api/league?board=batch|cohort[&week=last]` (students):
  `{ week, endsAt, boardName, members, top: [{ rank, name, level, title, xp, you }], me: { rank, xp, toNext, hidden } }`.
- `GET /api/teacher/league?batchId=…` (teachers) and `PATCH /api/engagement/me { leagueHidden }`.
- Backfill the current week from `XpEvent` on deploy (a one-off script).

### 7.4 App

- Home: a league card ("#4 this week · 80 XP to #3") opening a **League** screen with a two-way switch
  **My batch | 11th NEET**. Profile: "Hide me from leaderboards".
- Motion only on the Monday result and a rank-up; never a pulsing warning.

---

## 8. AI learning and study plan follow the NCERT syllabus order

The syllabus order is now in `papers/src/lib/syllabus-order.ts` (`chapterPosition`, `topicPosition`,
`compareTopics`). The roadmap already uses it (through `syllabusFor`). Still alphabetical:

| Where | Today | Change |
|---|---|---|
| AI learning companion ranking | ties broken by `a.key.localeCompare(b.key)` (`ai-learning/companion.mjs:90`, `intelligence.mjs:92`) | Ties broken by syllabus position: same priority and score → the topic taught earlier first |
| AI learning lists (areas, "doing well") | node order | Grouped by chapter in syllabus order, topics in syllabus order |
| Quest AI test topics | ties by `label.localeCompare` (`quest-ai/test-insights.ts:120`) | Syllabus position |
| Student guide (`student-plane.md`, not built yet) | plans a separate `chapter-order.ts` from a CSV, chapters only | **Drop `chapter-order.ts`.** `GuideTopic.order` = `chapterPosition × 1000 + topicPosition` from `syllabus-order.ts`, so "new topics in NCERT order" works at topic level too |

Plan tasks earn the bonus in §4.2 once the guide exists.

---

## 9. Making the XP flow clearer and more robust

1. **Breakdown in the ledger:** each `XpEvent` stores `base`, `difficulty`, `levelFactor`, `capped`, `guard`,
   `rulesVersion`. The XP pop can say *why* ("+16 · Medium") and tuning can be checked against real data.
2. **Rules version** in `config.ts` (`rulesVersion: 2`): old entries keep their values; no retroactive changes.
3. **One award path stays**: every source calls `award()` (no new side paths), now also updating `LeagueScore`.
4. **Level-up event:** when an award crosses a level, the response carries `levelUp: { from, to, title? }` for
   one celebration and the title unlock.
5. **Nightly check:** `StudentEngagement.totalXp` = sum of the ledger; repair and log any drift.
6. **Switch-over:** recompute every stored `level` from `totalXp` with the new curve (only goes up), behind a
   per-tuition setting so one tuition can try it first.

---

## 10. Phases (one at a time; each ends with tests in both repos)

| Phase | What | Repos | Depends on |
|---|---|---|---|
| **1. Syllabus order in AI learning** | §8 ties and lists; update `student-plane.md` | papers | — |
| **2. XP v2 + levels v2** | §4 table, level factor, cap 350, §5 curve and titles, §9 breakdown, level-up event, level recompute; app: titles and the XP-pop reason | both | — |
| **3. Difficulty calibration** | §3 nightly job, report first, then switch XP and chips to the effective difficulty | papers (+ chip in app) | 2 |
| **4. Leaderboards** | §7 LeagueScore, APIs, backfill, Home card, League screen, hide toggle, teacher view, Monday card | both | 2 |
| **5. Learn & check, plan bonuses** | §6 check questions and bonus; §4.2 plan bonuses when the guide ships | both | 2, guide |

## 11. Tests and checks

- `tests/xp-v2.test.ts`: every row of §4 (difficulty × level band × right/wrong), caps, the < 5 s guard,
  idempotency, rules version, breakdown fields.
- `tests/levels-v2.test.ts`: curve totals of §5.1, boundaries, "new level ≥ old level for every total".
- `tests/difficulty-calibration.test.ts`: guess correction, smoothing, bands, hysteresis, < 30 answers keeps label.
- `tests/league.test.ts`: both boards, late-night excluded, ties, hidden, minimum 4, week rollover, teacher view.
- **Balancing script** (`scripts/xp-simulate.mts`): the four personas over 730 days; fails if
  #1 > 3× median weekly XP, median L10 is not within 7–14 days, or a guess-tapper beats the median student.

## 12. Decisions for you (answers change the plan)

| # | Question | Recommendation |
|---|---|---|
| Q1 | Level factor: shrink only Easy/Medium (Hard always full), or every difficulty? | Easy/Medium only (§4.1) |
| Q2 | Leaderboards weekly only, or also monthly / all-time? | Weekly only (all-time boards freeze the order and discourage new students); level already shows long-term effort |
| Q3 | XP for reading: Learn & check (§6), or XP for opening a page? | Learn & check |
| Q4 | Effective difficulty also in teachers' PDF and test builders, or only for students (XP, chips, practice)? | Students first; teachers after the review report |
| Q5 | Cohort board key: program + class, or program + class + academic year? | Include the year when set (11th of 2026-27 and 2027-28 are different students) |
| Q6 | Boards on by default with "hide me", or off until the student opts in? | On, with hide (per the psychology doc); the tuition can switch boards off |
| Q7 | Switch existing students to the new levels at once, or let one tuition try it first? | One tuition first (per-tuition setting) |

## 13. Progress

### Phase 1 — done 2026-12-24
- `papers/src/lib/syllabus-order.ts`: `compareInSyllabus` (class, chapter, topic; accepts "11"/"12" and Botany/Zoology).
- Ties now go to the topic taught earlier in `ai-learning/companion.mjs` (study plan ranking), `ai-learning/intelligence.mjs`
  (recommendations) and `quest-ai/test-insights.ts` (student topics and the class's weak topics).
- `papers/student-plane.md`: no `chapter-order.ts`; `order` from `compareInSyllabus`; rule 7 names the agreed bonuses.

### Phase 2 — done 2026-12-24 (v2 is OFF until a tuition is switched)
- `config.ts` `ENGAGEMENT_V2` (all numbers of §4; cap **300**, see §4.3), `rulesVersionOf`, `levelFactorOf`, `practiceCapOf`.
- `levels.ts`: v1 functions unchanged; `levelsFor(version)`, `stepV2`, `titleOf`; `levelProgress` adds `title`.
- `award.ts`: rules version read with the on/off flag; an award's XP may be a rule of `{ version, level, msSinceLastAnswer }`;
  ledger `rulesVersion` + `breakdown`; v2 cap and curve; response adds `levelUp` and `breakdown`.
- `rules.ts`: `firstTryXp`, `mistakeFixedXp`, v2 self-assessment by difficulty. Test XP 80 in both.
- `Tuition.engagement.rulesVersion`, `XpEvent.rulesVersion/breakdown`.
- Switch: `node node_modules/tsx/dist/cli.mjs scripts/engagement-rules-v2.mts --tuition <id>` (dry run), then
  `--apply --confirm-db pcmb`; `--rollback` returns to v1. Tried end to end on a throwaway database.
- App: level title in the level chip ("Molecule · 140 XP to L6"), practice XP card rows per difficulty with
  "Easy pays 60% at your level" (`xp-plan.ts` `sessionReasons`). Works with v1 servers (falls back to one row).
- Tests: papers `tests/xp-v2.test.ts`, `tests/xp-balance.test.ts`, `tests/syllabus-order.test.ts` (+ compareInSyllabus);
  app `tests/xp-card.test.mjs`, `tests/engagement-progress.test.mjs`.
- Not done from §9: the nightly totalXp-vs-ledger check (do with Phase 3, which also writes per-award aggregates).

### Phase 3 — done 2026-12-24 (OFF until reviewed) · papers `854fdc1`
- `src/lib/difficulty/`: `calibrate.ts` (guess correction, smoothing k = 20 toward the label, bands with hysteresis,
  label kept below 30 answers), `evidence.ts` (practice first tries from the XP ledger, self-assessments, tests),
  `run.ts` (`calibrateAll`, report and write), `jobs.ts` (worker job `xp/calibrate`).
- `Question.calibration` (the label `difficulty` never changes). XP v2 pays by it (`effectiveDifficulty`); v1 keeps labels.
- **Before switching on:** run the read-only report against the live DB and review it:
  `node node_modules/tsx/dist/cli.mjs scripts/difficulty-report.mts` (writes `reports/difficulty-calibration/<time>/`).
  Then `DIFFICULTY_CALIBRATION=true` on the worker (nightly 02:30 IST); setting it off removes the schedule.
- Not done: students' difficulty chips and the practice mix by calibrated difficulty (Q4: after the review).

### Phase 4 — done 2026-12-24 · papers `9fc290f`, app `e415954`
- `LeagueScore` (per week, board, student), filled in `award()` (late-night XP left out), `lib/engagement/league.ts`.
- `GET /api/league?board=batch|cohort[&week=last]`, `PATCH /api/engagement/me {leagueHidden}`,
  `GET /api/teacher/league?batchId=…&board=…`, `Tuition.engagement.leagues=false` switches boards off.
- Cohort key: tuition | program | class | the batch's academic year; name "11th NEET".
- App: Home "League" card, League screen (My batch / class & exam, top 10 + you, last week, ends in, hide switch).
- `scripts/league-backfill.mts --week <key> --apply --confirm-db pcmb` fills a week from the ledger (idempotent).
- Account/tuition deletion removes LeagueScore rows.
- Not done: the teachers' League view in the app (the API exists), top-3 weekly badge (no badge system yet).

### Phase 5 — Learn & check done 2026-12-24 · papers `1748f92`, app `a60519f`
- Opening a topic's explanation (AI learning handler, real students only) records a `LearnCheck` for the IST day;
  practice answers sent with the topic's Learn page id count; the 3rd distinct one earns +15 once (v2 only).
- App: each practice answer sends `checkCellOf(node, user)`; the sheet shows "Learn & check: 2 of 3" / "+15 XP".
- Not done: study-plan task bonuses (+20/+30) — they need the student guide (`student-plane.md` Step 1).

### Also left
- The nightly check that `StudentEngagement.totalXp` equals the ledger sum (§9.5).
- One papers test was seen failing once and passing on rerun (flaky; not identified). Pre-existing failures:
  figure sources and the three joining-code tests (papers), create-test-flow (app).
