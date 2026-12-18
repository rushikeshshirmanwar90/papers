# Quest AI: using the AI model after every test

**Goal.** After each test, sort every student's topics into **Weak**, **Getting there** and
**Strong**. Then use the AI model to explain each student's weak topics, and the questions
they got wrong, in a way that fits their level. Do this for every student, without slowing
the server down during live tests.

**Scope.** "The website" here means the whole Quest product: the API in `papers` and the
student and teacher app in `pcmb-paper`. The `papers` web pages are only the admin console
and public pages; students and teachers use the app.

**Status (18 Dec 2026).** Phases 0–6 are built and merged into `main` in both repos, and both
`main` branches are pushed. Ollama runs on the Hostinger VPS and the deployed app reaches it, so
there is nothing to install on the Mac: stages A1 and A2 of **§13** become "open the tunnel"
(`student-plane.md`, Step 0, part G). Whether the server's AI is really on is shown by
`/api/health?detail=1` (`ai.reachable`). §13 lists the steps to check it, from this Mac to the server. It extends Phase 7 of `docs/redis-bullmq/PLAN.md` ("AI
explanations, pre-generated first and then queued") and does not replace it: Phase 2 below
*is* that Phase 7. See **§12 What was built** at the end for what is done, what still needs
the server, and the decisions taken.

---

## 1. What exists today (analysis)

### 1.1 Test results already have topic data
| What | Where | Notes |
|---|---|---|
| Each test question carries `subject`, `standard`, `chapter`, `topic`, `difficulty`, `correctAnswer`, `explanation` (the worked solution) and `sourceId` (its bank question) | `src/models/TestRoom.ts` | This is enough to classify by topic and to ground a "why was I wrong" explanation in the real solution. |
| Each answer stores `selected` and `correct` | `src/models/TestAttempt.ts` | **No time per question**: only `timeTakenSeconds` for the whole attempt. |
| After results are released, the student gets their rank, accuracy, topic list and weak topics | `ownAnalytics()` → `topicPerformance()` / `weakTopics()` in `src/lib/test-results.ts`; returned by `GET /api/tests/:id` | The advice for a weak topic is a fixed sentence: *"Revise X concepts and practise more questions from this topic."* |
| The app shows it on the test review screen | `TopicPerformanceList` and `WeakTopicsSection` in `pcmb-paper/src/screens/student/test-runner.tsx` | **This is the main place to plug the AI in.** |
| Results are released by the worker's `close` job when the test ends | `TEST_HANDLERS.close` in `src/lib/test-jobs.ts` | **This is the trigger for "after the test".** |

### 1.2 Three different rules decide "weak" and "strong"
| Where it's used | File | Needs before judging | Weak | Middle | Strong |
|---|---|---|---|---|---|
| One test's result (student and teacher) | `src/lib/test-results.ts` | 2 answers (student), 5 (batch) | < 40 % | "average" | ≥ 70 % |
| Roadmap and teacher analysis (all tests + practice) | `src/lib/topic-stats.ts` | 3 answers | < 40 % | "average" | ≥ 70 % |
| AI Learning profile and companion | `src/lib/ai-learning/intelligence.mjs` + `companion.mjs` | 10 answers, 5 questions, 2 sessions | < 40 % | "developing" | ≥ 70 % |

The percentages are the same everywhere, but the minimum evidence and the names differ. So
the same topic can be "weak" on the test screen, "not enough" on the AI Learning screen and
"average" on the roadmap. This has to be fixed first (Phase 0), or students will see
contradictory messages.

### 1.3 The AI engine is already good, and already aware of the student's level
- `src/lib/ai-learning/explain.ts` builds a prompt from the **NCERT passage** for the topic,
  the student's **level** (Foundation / Developing / Proficient / Advanced, from
  `understandingOf()` in `companion.mjs`) and a **mode** (simpler / example / detailed).
- **No student data goes into the prompt**, only curriculum names, the level and the
  passage. Every answer is therefore shareable between students.
- Answers are saved in `ai_topic_explanations` (`explanation-store.ts`) and reused, so each
  is generated only once.
- **Limits today:** one generation at a time per web process; a throttle of 6 per minute
  per student, kept **in memory**; the phone waits **up to 330 s** on one HTTP request.

### 1.4 The background-job infrastructure is ready, with an empty `ai` queue
- `src/lib/infra/config.ts` already defines the `ai` queue: concurrency 1, and **heavy**,
  meaning it takes no new jobs while 50+ students are in a live test (`HEAVY_QUEUES`,
  `LIVE_TEST_PAUSE_AT`).
- `src/worker/registry.ts` has `ai: {}`: the queue exists, but no jobs are written for it yet.
- The redis-bullmq plan puts Ollama on the same 4-core KVM 4 as the API and MongoDB, at
  the lowest CPU priority and capped at 3 cores.

### 1.5 Capacity: this is the main constraint
`qwen3.5:4b-q4_K_M` on a CPU takes roughly **1–2 minutes per explanation**, so about
**30–50 an hour**, one at a time. With hundreds of students, **almost everything must be
generated ahead of time and shared**. Live generation can only fill gaps.

### 1.6 Gaps this plan closes
1. Weak topics after a test get fixed text, not an explanation.
2. A student never learns *why their chosen option was wrong*.
3. Three different classifiers give conflicting labels.
4. Explanations are generated while the student waits (up to 5½ minutes) and can't be
   prepared in advance.
5. Teachers get no AI help with what to re-teach.
6. There is no feedback loop: nobody can report a bad explanation, and quality isn't measured.

---

## 2. Design decisions

**D1. Code classifies; the AI explains.** Topic levels are computed by plain, testable code
from answer counts. The model never decides whether a student is weak: that has to be
repeatable, explainable to parents and teachers, and free.

**D2. One classifier, four labels, two views.**

| Label (shown to the student) | Rule (on answered questions) | AI level it maps to |
|---|---|---|
| **Weak** | accuracy < 40 % | Foundation |
| **Getting there** | 40 % – 69 % | Developing |
| **Strong** | ≥ 70 % | Proficient (Advanced only with the existing "hard questions" rule) |
| **Not enough yet** | fewer answers than the minimum | not known: start simply |

- **This test:** computed from this attempt only, with a minimum of 2 answered questions
  per topic (as today).
- **Overall:** computed from all released tests and practice, with the stricter
  `intelligence.mjs` evidence rule.
- The screen shows both: *"Weak in this test · Getting there overall"*. The explanation's
  level comes from **Overall** when that is confident, otherwise from **This test**.
- All three current places call the new shared module, so the labels agree everywhere.

**D3. Content is made per topic, level and mode, never per student.** One explanation of
"Projectile motion, Foundation, simpler" serves every weak student in every tuition. This
is what makes pre-generation possible, and it keeps student data out of the model.

**D4. Mistake explanations are made per question, not per student.** One generation per
bank question (`sourceId`) explains the correct answer and **why each wrong option is
wrong**. A student who picked B is shown the B part first. It is grounded in the question's
own `correctAnswer` and worked `explanation`, and reused in every later test that uses the
question.

**D5. Nobody waits for the model.** A stored answer is shown instantly. If none exists, the
app says *"Your explanation is being prepared"* and the student gets a push notification
when it is ready. The 330-second wait goes away (it stays only for old app builds).

**D6. Never disagree with the answer key.** A question explanation that names a different
correct option than `correctAnswer` is rejected and never shown. Every AI text carries the
existing notice ("AI-generated … may contain mistakes").

**D7. Teachers stay in control.** A teacher sees exactly what their students see and can
hide a bad explanation, which removes it and queues a new one.

---

## 3. What the student experiences

### 3.1 Right after results are released (test review screen)
A new **"Your topics from this test"** card replaces the fixed weak-topic text:

```
Weak (2)           Projectile motion  · 1 of 4 correct   [Study now]
                   Work-energy theorem · 0 of 2 correct  [Study now]
Getting there (1)  Newton's laws       · 3 of 5 correct  [Practise]
Strong (2)         Kinematics, Units                     [Go deeper]
```

### 3.2 What each label leads to
| Label | What the AI does | Then |
|---|---|---|
| **Weak** | Explains from the basics (`simpler` mode, Foundation level, from NCERT), then shows **"Your mistakes in this test"**: each wrong question with *why your option was wrong* and the correct method | 3 easy practice questions on the topic, then *"Check again"* (a 5-question re-check). A pass moves the topic up. |
| **Getting there** | A worked example (`example` mode, Developing level) plus the common traps, then the student's own mistakes | Mixed practice at medium difficulty |
| **Strong** | No automatic explanation. *"Go deeper"* (`detailed` mode) is optional | Harder questions, plus a revision reminder after 3 weeks (the existing `revisionUrgency`) |
| **Not enough yet** | *"Explain simply"* is available on request | A short diagnostic check (the existing self-assessment flow) |

Practice at the right level (3.2's last column) is built in `student-plane.md`, Steps 1 and 2 (F7).

### 3.3 After the test
- **Home → Today's plan.** The companion's roadmap (`buildCompanion`) puts weak topics from
  the latest test first: *"Study now: Projectile motion (from Physics Test 3)"*.
- **Push notification** when results are out: *"Your results and study plan are ready"*.
  This uses the existing `TEST_RESULTS_PUSH` flag.
- The Home plan itself (a guide that starts from the whole syllabus) is in `student-plane.md`, Steps 1 and 2.
- **Progress.** After practice or a re-check, the topic is classified again and the student
  sees it move: *Weak → Getting there*.

---

## 4. What the teacher experiences
- **Test results → class topics.** Uses the batch's weak topics (already computed for the
  batch analysis). For each weak topic, **AI re-teaching notes**: the likely misconceptions,
  drawn from *which wrong options were chosen most*, plus a short plan for re-teaching it.
  Only counts go to the model (for example "Q4: 18 chose B, 5 chose C"), never names.
- **See what the students see.** Teachers can open the explanation of any topic or question.
  *Hide* removes a bad one and queues it to be made again.
- **Optional setting per tuition:** "Teachers approve AI explanations before students see
  them." Off by default, because it would slow things down.

---

## 5. Backend design (`papers`)

### 5.1 New modules
| File | Purpose |
|---|---|
| `src/lib/quest-ai/classify.ts` | The one classifier (D2). `test-results.ts`, `topic-stats.ts` and `intelligence.mjs` all call it. |
| `src/lib/quest-ai/test-insights.ts` | For one released test: each student's topics with both views, their wrong questions, and the content that is needed. Pure code, no model. |
| `src/lib/quest-ai/question-explain.ts` | Prompt, output check (D6) and store for per-question mistake explanations |
| `src/lib/quest-ai/teacher-notes.ts` | Prompt and store for class re-teaching notes |
| `src/lib/quest-ai/jobs.ts` | The `ai` queue handlers, registered in `src/worker/registry.ts` |

### 5.2 The flow after a test
```
test ends ── tests:close job (exists) ── results released
                    │
                    └─► tests:insights {testId}          (new, light, runs at once)
                           • classify every student (code only)
                           • save to ai_test_insights
                           • list the content that is missing:
                               topic × level × mode   (weak + getting there)
                               question explanations  (every wrongly answered sourceId)
                               teacher notes          (the batch's weak topics)
                           • enqueue each missing item on the ai queue
                    │
                    ▼
            ai queue (concurrency 1, paused while 50+ students are in a live test)
              ai:topic     {nodeId, level, mode}     jobId = store id  (duplicates merge)
              ai:question  {sourceId}                jobId = hash(prompt version, model, question)
              ai:teacher   {testId, topic}
                    │
                    ▼
            saved ─► push notification "Your study plan is ready" (once per student per test)
```

### 5.3 Job priorities (BullMQ `priority`, lower runs first)
1. A student is waiting on screen (a live request that missed the store).
2. Weak-topic explanations for a test just released, ordered by **how many students are weak** in the topic.
3. Question explanations, ordered by **how many students got the question wrong**.
4. Teacher notes.
5. Background pre-generation of the whole syllabus (night-time filler).

### 5.4 API
| Endpoint | Who | Returns |
|---|---|---|
| `GET /api/tests/:id/insights` | student: their own; teacher: the class | Topics with both labels and the content status (`ready` / `preparing`) |
| `POST /api/ai-learning/me/explain` with `Prefer: async` | student | `200` with the stored answer, or `202 {jobId, position}` |
| `GET /api/ai-learning/jobs/:id` | student | State, place in line, or the result |
| `GET /api/tests/:id/questions/:index/explanation` | a student who took the test, after release; its teachers | The mistake explanation, with the student's chosen option first |
| `POST /api/ai-learning/feedback` | student, teacher | Helpful / not helpful, plus a reason |
| `POST /api/ai-learning/content/:id/hide` | teacher, tuition | Hides it and queues a new one |

Old app builds keep the current synchronous behaviour: without the `Prefer: async`
header, the API waits for the result as it does today.

### 5.5 Storage (MongoDB)
| Collection | Key | Notes |
|---|---|---|
| `ai_topic_explanations` | exists | Unchanged; also filled by jobs now |
| `ai_question_explanations` | hash(prompt version, model, question text + options + answer + solution) | Editing a question in the bank changes the hash, so a new explanation is made |
| `ai_test_insights` | `{testId, studentId}` | The classification snapshot shown on the review screen |
| `ai_teacher_notes` | `{testId, topic}` | |
| `ai_feedback` | `{contentId, userId}` | One vote per person |

### 5.6 The question-explanation prompt (outline)
Input: question text, options, **correct answer**, the **worked solution** and the topic's
NCERT passage when one exists. Instructions:
1. State the correct option and the key idea in one line.
2. Solve it step by step, following the given worked solution (LaTeX for maths).
3. For each wrong option: the mistake that leads to it, in one or two lines.
4. Give one tip for avoiding the trap next time.

**Checks before saving:** the output names the same correct option as `correctAnswer`,
includes every wrong option, and passes the existing format parser (`explanation-format.ts`)
and length cap. A question with no worked solution gets a "general" label, like ungrounded
topics today.

### 5.7 Limits
- Move the throttle and in-flight map to Redis, so they hold across web processes (Phase 7 of
  the redis-bullmq plan).
- **Daily cap per student on new generations** (suggested: 15). Stored answers are unlimited.

---

## 6. App changes (`pcmb-paper`)
| Where | Change |
|---|---|
| `screens/student/test-runner.tsx` (Review) | Replace `WeakTopicsSection` with the "Your topics from this test" card (§3.1); each row opens the Learn page |
| `features/syllabus/subtopic-learning-screen.tsx` | Accept `?from=test:<id>` and the level; add a **"Your mistakes in this test"** section |
| New `features/ai-learning/mistake-card.tsx` | One wrong question: the student's option, why it's wrong, the correct method (reuses `ExplanationView`) |
| `features/ai-learning/api.ts` / `use-explanation.ts` | Handle `202`, poll every 3 s, show "Being prepared, you're #3 in line" or "We'll notify you" |
| Teacher test results screen | Class topics with re-teaching notes; *Hide* on any explanation |
| Push notification handler | "Your study plan is ready" opens the test review |

---

## 7. Phases

Each phase ships on its own and is useful without the next.

| # | Phase | Main work | Done when |
|---|---|---|---|
| **0** | **Measure and unify** | Build `quest-ai/classify.ts` and switch the three call sites to it, with tests. Measure seconds per generation on the KVM 4. Count the syllabus topics. Build a 30-item evaluation set (topics + questions, with expected key points). | All screens show the same label for a topic; real generation time and topic count are known. |
| **1** | **Topic insights after a test (no AI yet)** | `tests:insights` job, `ai_test_insights`, `GET /tests/:id/insights`, the new review-screen card linking to the Learn page at the right level | A student sees Weak / Getting there / Strong after every test and can open a stored explanation in one tap. |
| **2** | **Background AI queue** (= redis-bullmq Phase 7) | `ai:topic` handler, priorities, `202` + polling, Redis throttle, daily cap, night-time pre-generation of Foundation-simpler and Developing-example for every topic | No student waits on an open request; weak-topic explanations from a test are ready within the hour after release. |
| **3** | **Mistake explanations** | `ai:question` handler, prompt and checks (§5.6), store, endpoint, `mistake-card.tsx` | Every wrongly answered question in a released test has a checked explanation; none contradicts the answer key in the evaluation set. |
| **4** | **Study plan and follow-up** | Companion puts test weak topics first; results push; 5-question re-check; re-classification after practice | A weak topic visibly moves up after the student practises and passes the re-check. |
| **5** | **Teacher AI** | `ai:teacher` notes, teacher views, *Hide* + regenerate, optional approval setting | A teacher sees re-teaching notes for the class's weak topics the day results are released. |
| **6** | **Quality loop** | Feedback buttons, weekly report (helpful %, hidden count, worst topics), evaluation set run on each prompt or model change (bumping `PROMPT_VERSION` regenerates) | Quality is measured, and a model upgrade can be tested before it goes live. |

**Order: 0 → 1 → 2 → 3 → 4 → 5 → 6.** Phase 1 delivers value before any AI work. Phase 2
must come before 3, because question explanations depend on the queue.

---

## 8. Capacity budget (check against the Phase 0 measurements)
Assume **90 s per generation** and **~40 per hour** when there is no live test.

| Workload | How many | Time |
|---|---|---|
| One 30-question test, mistake explanations | ≤ 30 (one per question, reused later) | ≤ 45 min, once |
| Weak topics of one test | usually 5–15 (shared by all students) | 10–25 min |
| Teacher notes for one test | 3–8 | 5–12 min |
| Whole syllabus, 2 recipes per topic (pre-generation) | 2 × number of topics | spread over nights |

Over time, most requests are answered from the store. If the queue keeps falling behind,
the options in order are: (1) pre-generate more at night; (2) a second Ollama machine (the
queue already supports more workers); (3) a GPU box or a hosted model. A hosted model would
mean question text leaves your servers, so it needs your decision.

---

## 9. Safety and quality rules
1. **No personal data in prompts:** no names, IDs or individual answers. Teacher notes get
   counts only.
2. **The answer key always wins** (D6). Grounded texts name their NCERT source; ungrounded
   ones say they are general.
3. **Every AI text is labelled** with the existing notice and can be reported.
4. **No AI work during big live tests:** the heavy-queue pause stays.
5. **Fail safe:** if Ollama or Redis is down, students still see their classification and
   the bank's own worked solution. Only the AI text is missing.
6. **The repo is public:** the Ollama URL, model and keys stay in `.env` and are never committed.

---

## 10. How success is measured
- % of weak topics with a ready explanation within 1 hour of results being released (target: 95 %).
- % of explanations marked helpful (target: 80 %+), and the number hidden by teachers.
- Re-check pass rate on weak topics after studying, and how many topics move up a level per student per month.
- Median wait for an explanation that was not stored yet.
- Server: no increase in exam request latency during live tests (the redis-bullmq simulator).

---

## 11. Decisions needed from you
| # | Question | Recommendation |
|---|---|---|
| 1 | Do skipped questions count against a topic? Today `topic-stats.ts` ignores them, but `intelligence.mjs` counts them in mastery. | **Count them as not yet shown:** a topic the student skipped entirely shows as *Weak: not attempted*, not as "not enough". |
| 2 | Thresholds: Weak < 40 %, Strong ≥ 70 %. | Keep them; they match all three current rules. |
| 3 | Daily cap on new AI generations per student. | 15 |
| 4 | Do teachers approve explanations before students see them? | Off by default, on per tuition if wanted |
| 5 | Pre-generate the whole syllabus, or only topics that tests actually use? | Topics used in tests first, then the rest at night |
| 6 | If the CPU model can't keep up: a second CPU box, a GPU box, or a hosted model? | Decide after measuring Phase 2 |

---

## 12. What was built (branch `feature/quest-ai`)

The §11 recommendations were taken as the decisions: skipped questions count (as "not yet
shown"); thresholds 40 % / 70 %; a daily cap of 15 new generations (`QUEST_AI_DAILY_CAP`);
no teacher approval step; pre-generation of tested topics first; no hosted model.

| Phase | Built | Where |
|---|---|---|
| 0 | One classifier for every screen; 30-item evaluation set; scripts to measure seconds per generation and count syllabus topics | `src/lib/quest-ai/classify.ts`, `data/quest-ai/eval-set.json`, `npm run quest-ai:eval` (`--count-topics`, `--limit 3`) |
| 1 | `tests:insights` job after every release (also on the 10-minute sweep and on first read); `ai_test_insights`; `GET /api/tests/:id/insights`; the app's "Your topics from this test" card | `test-insights.ts`, `test-jobs.ts`, app `features/quest-ai/test-topics-card.tsx` |
| 2 | `ai` queue handlers, priorities 1 / 1xxx / 2xxx / 3000 / 4000, `Prefer: respond-async` → `202` + `GET /api/ai-learning/jobs/:id`, limits in Redis with the daily cap, night-time pre-generation (01:00 India time) | `jobs.ts`, `queue.ts`, `limits.ts`, `handler.ts`, app `use-explanation.ts` |
| 3 | Mistake explanations per question, checked against the answer key and every wrong option; `GET /api/tests/:id/questions/:index/explanation`; app mistake card and "Your mistakes in this test" on the Learn page | `question-explain.ts`, app `mistake-card.tsx`, `subtopic-learning-screen.tsx` |
| 4 | Companion puts the latest test's weak topics first; "Check again" opens a 5-question self assessment; Overall is worked out on every read, so a topic visibly moves up after practice; push "Your study plan is ready" (with `TEST_RESULTS_PUSH=true`) | `companion.mjs`, `test-insights.ts` `contentReady`, app `practice-place.ts` |
| 5 | Teacher re-teaching notes from option counts only; class topics with Hide on the teacher's results | `teacher-notes.ts`, app `class-topics.tsx` |
| 6 | Helpful / not helpful on every AI text; Hide + remake; weekly report | `quality.ts`, `npm run quest-ai:report` |

**Visible changes to check before merging**
- Overall labels (roadmap, student home, teacher analysis, AI Learning) now need 10 questions,
  5 distinct questions and 2 sessions (a day of practice counts as one). Topics with less show
  "Not enough yet" where they used to show a level after 3 answers.
- Skipped questions now count against a topic in test results, for students and teachers, so
  some topics that were "Not enough data" or "Strong" become "Weak".
- Words: "Average" → "Getting there", "Needs work" → "Weak", "Doing well" → "Strong".

**Still to do:** switch the AI on (§13). Not built: the optional per-tuition "teachers
approve first" setting (§4, decision 4: off); the follow-up practice by level of §3.2 and the
latest test's weak topics on Home (§3.3): both are planned in `student-plane.md`, Steps 1 and 2.

**Fixed on 18 Dec 2026:** a "not helpful" vote counts without a reason; "being prepared" and the
notification are shown only when true; one refused explanation no longer holds back a student's
notification; the evaluation and report scripts read `.env` and are in the Docker image; teachers
can open and hide the question and topic explanations their students read (20 hides a day each);
tapping a "test" notification opens that test; a hidden explanation's remake keeps its job id, so
a student who opens it meanwhile waits for the new text; `/api/health?detail=1` shows `ai`.

---

## 13. Turning the AI on (integration steps)

The code is in place; what is missing is a running model, a worker and a test with real
students. Do the stages in order: each one checks the one before it. Nothing here needs a
code change; everything is `.env`, services and checks.

**Where it stands today (13 Dec 2026)**
| | Status |
|---|---|
| `papers/.env` | The **server's** Ollama address and the model name (`qwen3.5:4b-q4_K_M`); `deploy.sh` copies this file to the VPS and refuses `127.0.0.1`/`localhost` there |
| `papers/.env.local` | The **Mac's** address, `AI_LEARNING_OLLAMA_URL=http://127.0.0.1:11434`, through the tunnel of A1 |
| Ollama | Runs on the Hostinger VPS. The Mac reaches it through an SSH tunnel, nothing is installed here |
| Redis | In the code since the redis-bullmq merge (cache + queue, two servers in `docker-compose.yml`). On this Mac: the same two from `docker-compose.dev.yml` (cache `127.0.0.1:6381`, queue `127.0.0.1:6380`), set in `.env` as `REDIS_CACHE_URL` / `REDIS_QUEUE_URL` |
| Server | Deployed app reaches Ollama; `TEST_RESULTS_PUSH` off. Check `ai.reachable` in `/api/health?detail=1` |

Tests released in the week before the AI is switched on are prepared by themselves once the
worker runs with a model (the 10-minute sweep); an older one when somebody opens its result.

Without a model the app still works: topics are classified and the bank's worked solutions
are shown; only the AI text is missing (§9 rule 5).

### Stage A: on this Mac (about an hour)
| # | Step | Check |
|---|---|---|
| A1 | Open the tunnel to the VPS's Ollama and keep it open: `ssh -N -L 11434:127.0.0.1:11434 root@<vps-ip>` (Ollama directly on the server: `-L 11434:172.17.0.1:11434`). Put `AI_LEARNING_OLLAMA_URL=http://127.0.0.1:11434` in `.env.local` only. | `curl http://127.0.0.1:11434/api/version` answers |
| A2 | The model is already on the VPS (`ollama list` there). Its name must match `AI_LEARNING_OLLAMA_MODEL` exactly. | The name is listed |
| A3 | Measure: `npm run quest-ai:eval -- --limit 3` in `papers`. | 3 items written, seconds per generation printed |
| A4 | Start Docker Desktop, then the two Redis servers: `npm run redis:dev` (`npm run redis:dev:stop` to stop). Never in the app image: the web and worker containers each need to reach the same Redis. | `docker compose -f docker-compose.dev.yml ps` shows both healthy |
| A5 | Run the backend and the worker on the throwaway database: `npm run dev:local -- --worker`; the app against it (`EXPO_PUBLIC_API_URL=local`). | The worker log lists `ai×1`; the app logs in to the local server |
| A6 | Walk-through: make a short test in one batch (two topics, 6–8 questions), answer it as 2–3 students (get some wrong, skip a topic), close it. | see below |

What A6 must show:
1. **Student, test review → Topics:** "Your topics from this test", with Weak / Getting there /
   Strong groups, "1 of 4 correct" lines and a fully skipped topic as Weak.
2. **Study now:** the Learn page explains the topic at once (simpler style), with "Your
   mistakes in this test" below; "Why was B wrong?" names the right answer and the chosen
   option's mistake.
3. **Check again:** opens a self assessment on that topic, already set to 5 questions.
4. **Teacher, test results:** "Topics to re-teach" with the option counts and AI notes; Hide
   removes a note and a new one appears.
5. **Helpful / not helpful** saves, and the explanation's place in line shows while it is
   written (with Redis on).

### Stage B: the server (KVM 4, as in `docs/redis-bullmq/DEPLOY.md`)
| # | Step | Check |
|---|---|---|
| B1 | Ollama is not in `docker-compose.yml`: it runs on the VPS (in Docker: join the network with `docker network connect --alias ollama quest_default <container>`, address `http://ollama:11434`; directly: `http://172.17.0.1:11434`; another VPS: Tailscale). Never a public address: the app refuses one. | `/api/health?detail=1`: `ai.reachable: true` |
| B2 | Pull the model on that machine: `ollama pull qwen3.5:4b-q4_K_M`. | `ollama list` there |
| B3 | `.env`: `AI_LEARNING_OLLAMA_MODEL=qwen3.5:4b-q4_K_M`, `WORKER_QUEUES=all` (or a list that includes `ai`), `REDIS_PASSWORD` set. Leave `QUEST_AI_*` empty for the defaults (cap 15/day, 60 pre-generated a night at 01:00). | — |
| B4 | Push both `main` branches, build and deploy the image, `docker compose up -d web worker`. | `/api/health?detail=1`: the worker runs `ai`; `ai` counts are listed |
| B5 | Measure on the real CPU: `docker compose exec worker node dist/quest-ai-eval.mjs --limit 3`, then `--count-topics`. Put the numbers into §8. | Median seconds and topics per night known |
| B6 | Run the whole evaluation set once (`node dist/quest-ai-eval.mjs`) and keep its report as the baseline: the container prints it, so copy it out. | Every question "agrees with the key" |
| B7 | If a generation takes over ~3 minutes, lower `QUEST_AI_PREGEN_PER_NIGHT` (or the model size) before going on. | §8 budget still fits |

### Stage C: the app
| # | Step | Check |
|---|---|---|
| C1 | The app changes are JavaScript only (no native module), so they can go out as an EAS update to current builds: `bunx eas-cli update` / `npx eas-cli@latest update` on the production channel. | A phone on the update sees the new topics card |
| C2 | Older builds keep working: without `Prefer: respond-async` the server still writes the explanation inside the request, as before. | An old build still gets explanations |

### Stage D: the first real test
1. Pick one batch's next test. Keep `TEST_RESULTS_PUSH` off.
2. When results are released, watch the worker log: one `tests/insights` job, then `ai`
   topic, question and teacher jobs. The heavy-queue pause holds them while a big test is live.
3. Within the hour, open the review as a student and the results as the teacher (A6 list).
4. If it looks right, set `TEST_RESULTS_PUSH=true` and restart `web worker`: students get
   "Results are out", then "Your study plan is ready" once their explanations exist.
5. Every week: `npm run quest-ai:report`, or on the server `docker compose exec worker node dist/quest-ai-report.mjs` (helpful %, hidden, worst topics, % of weak topics
   ready within an hour; targets in §10).

### Switches if something goes wrong
| Problem | Switch |
|---|---|
| The AI writes bad text | Teachers hide it (the topic and question explanations students read, and the notes); or empty `AI_LEARNING_OLLAMA_MODEL`: AI text stops, classification and worked solutions stay |
| The server is slow during tests | Already: `ai` is a heavy queue, held while `LIVE_TEST_PAUSE_AT` (50) students are in a test |
| Night-time generation is too much | `QUEST_AI_PREGEN=false`, or a lower `QUEST_AI_PREGEN_PER_NIGHT` |
| Redis or the worker is down | Nothing to do: explanations are written inside the request, as before the queue |
| Too many notifications | `TEST_RESULTS_PUSH` empty |
