<!-- The public copy of the Redis + BullMQ plan, in the papers repo so the whole team (and their
     Claude) can read it. Paths like D:\TuitionAI-Lab\papers are the repo root on the owner's PC;
     pcmb-paper is the app repo. Deploying: start with DEPLOY.md next to this file. -->
# Redis + BullMQ: phased plan

Scope: backend `papers/` (Next.js 14 API, Mongo) and app `pcmb-paper/` (Expo).
Started 2026-12-09.

---

## ▶ RESUME HERE

| | |
|---|---|
| **Current step** | **Steps 1–4 and 5a–5d done** on branch `feature/redis-bullmq` in `papers/` (+ the small app change in `pcmb-paper/`). Steps 1–5d are pushed to `origin/feature/redis-bullmq` (head `59dd37b`, 2026-12-12). 5b (students lock their own attempt, `EXAM_LOCKING_DESIGN.md`) is behind `EXAM_STUDENT_LOCKS`, off by default. Last session: 2026-12-12 (5d). |
| **Next action** | **Option 3: the move to the KVM 4, with a load test on it first** (§9.1; the load test fits between "Before the day" and "On the day", while the box has no live traffic). Option 2 is done (2026-12-12): heartbeat every 10 s in the app (`pcmb-paper` `706eae8`) + the backend's 25 s "seen" window (`papers` `273492a`), pushed to `origin/feature/redis-bullmq` in both repos (2026-12-12). With it, 1,000 of 1,000 students submit on 3 web processes (§5 "Step 5e"). **Release order: backend first, then the app** (an old backend would show the new app as "not verified" between heartbeats). |
| **Waiting on the user** | (0) A security fix is pending (details with the repo owner, kept out of this public repo). (1b) Decide when to turn on `EXAM_STUDENT_LOCKS=true` (race tests and simulator pass; recommended before any test of 100+ students). (1c) **Deploy 5d before any test of ~500+ students**: without it a real test (with a roster) runs the web process out of memory at ~1,000 in the start rush. (2) Move to the KVM 4 with the runbook in §9.1, or deploy on the KVM 1 first with the KVM 1 values from `infra.env.example`. On the VPS, raise nginx `worker_connections` above 1,024 before a test of ~500+ students. (3) Ship the app change with the next app release (not urgent: old builds keep working). (4) Decide whether to turn on `TEST_REMINDERS` / `TEST_RESULTS_PUSH` (both off). |
| **How to resume with Claude** | Open Claude Code in `D:\TuitionAI-Lab` and say: *"Resume REDIS_BULLMQ_PLAN.md"*. |

### Step 5d, as planned (decided 2026-12-12, done the same day: what was built is in §5 "Step 5d")

Goal: the same 4 cores answer more exam requests. Each part is measured with the simulator before the next; commit after each.

1. **Profile first** (~15 min). Run the load stack with the CPU profiler and summarize by module and function. Method: `NODE_OPTIONS=--cpu-prof --cpu-prof-dir=/tmp/prof` on the web container, 300 students for 1 minute, `docker compose stop web`, `docker cp` the `.cpuprofile`, add up self time. Compare with the 5a profile: Mongoose ~18%, driver + BSON ~18%, GC + socket writes ~18%, Next.js ~5%, idle ~23%.
2. **2b, session cache** (the main part; the only risky one). `requireAccount` in `papers/src/lib/auth.ts` reads the User and checks the Tuition on **every** request: 2 of a status check's 4 DB calls.
   - Cache what it needs in Redis (`session:<userId>`, ~30 s), and fail open: Redis down → read MongoDB as today.
   - Keep the promise in `auth.ts:12`: turning an account off, a password change or a tuition being turned off "takes effect at once". So every writer must call `forgetSession(userId)` (and a tuition's writer, for its users).
   - The writers to cover, found by `tokenVersion`: `api/admin/tuitions/[id]/password`, `api/admin/users/[id]/password`, `api/admin/users/[id]`, `api/auth/change-password`, `api/auth/reset-password`, `api/tuition/students/[id]/password`, `api/tuition/students/[id]`, `api/tuition/teachers/[id]/password`, `api/tuition/teachers/[id]`, `lib/mail-jobs.ts`.
   - Also every write to `active`, `role`, `tuitionId`, `batchId`, `mustChangePassword`, `accountStatus`, and a Tuition's `active`: grep `User.updateOne|updateMany|findByIdAndUpdate|.save(` and `Tuition.*active`. The plan's estimate was ~22 writes in 12 files.
   - Tests: each writer clears the cache (a request right after is refused); Redis down → still correct.
   - The load stack has no Redis: add a `redis` service to `scripts/load/compose.yml` (or an override) to measure it.
3. **Lighter documents** (low risk). Where a hot path only reads, use `.lean()` and/or select only the needed fields. Examples: the User in `requireAccount` (whole document today); the room in `testFor({ exam: true })` without `roster` when the route doesn't need it; `currentAttempt`'s attempt.
4. **Measure**: `EXAM_STUDENT_LOCKS=true`; 500 students on 1 web process; 1,000 on 3 web processes, with and without `--app-2e`. Compare with 5c: 488 / 500, 812 / 1,000, 846 / 1,000 (2e).

After 5d (the order the user agreed):
- **Option 2:** the app change 2e plus a longer network heartbeat (10–15 s). It is a product decision: ask the user. Leaving the app is reported at once whatever the interval.
- **Option 3:** run the simulator on the real KVM 4 after the move, as its cores may differ from the dev PC's.
- Then the rest of Phase 2 (2h teacher monitor cache; 2a/2e as needed), and Steps 6–9.

How to run things (all learned the hard way):
- **Unit suites:** `npx tsx --test --test-timeout=120000 --test-force-exit "tests/**/*.test.ts" > log 2>&1`, never through `grep` (it shows nothing until the end). Expect only the 3 old joining-code failures. Also run with `EXAM_STUDENT_LOCKS=true`.
- **Redis tests:** `docker run -d --rm --name quest-test-redis -p 6390:6379 redis:7.4-alpine`, then `TEST_REDIS_URL=redis://127.0.0.1:6390`. If Docker Desktop restarts, Redis is gone and those tests hang.
- **Load stack:**
  - one web process: `docker compose -f scripts/load/compose.yml up -d --build --wait`;
  - three web processes: add `-f scripts/load/compose.replicas.yml` with `LOAD_WEB_REPLICAS=3 LOAD_WEB_MEM=1g`;
  - with the cache Redis (as production): add `-f scripts/load/compose.redis.yml`;
  - since 5d the simulator seeds a test **with a roster**, as the app creates them; `--legacy-test` for the old shape (comparable with results before 5d);
  - **start a fresh stack for each 1,000-student run**: the load stack doesn't restart a crashed web process, so a crash spoils every later run;
  - run-to-run noise on this PC is large (±15% throughput): compare A and B **back to back**, or by CPU at the same unsaturated load (150 students).
  - Then `npx tsx scripts/load/exam-sim.mts --students N --minutes 2 --stats <containers> --out file.json`, and `down -v` after. Each run takes ~2.5 min; a rebuild ~3–4 min.
  - Reports go in `papers/scripts/load/results/`.

### Implementation steps (the order things are built)

The phases in §3 say *what*; these steps say *in which order*. Low-risk work comes first, and the exam path waits until the simulator can measure it.

| Step | Builds | Phase | Status |
|---|---|---|---|
| 1 | Redis + BullMQ infrastructure, worker process, live-test guard, `/api/health`, Docker/compose | 1 (code part) | ✅ done 2026-12-09 |
| 1b | Retuned for the shared KVM 4: defaults, `mongo` + `ollama` compose services, Ollama CPU/RAM caps | 1 | ✅ done 2026-12-11 |
| 2 | Mail + push queues (+ app `emailStatus` handling) | 5 | ✅ done 2026-12-11 |
| 3 | XP queue + scheduled test jobs (remind, deadline, close, sweep); `warm` waits for 2a | 4 | ✅ done 2026-12-11 |
| 4 | Simulator + perf counters: the baseline before touching the exam path | 0 | ✅ done 2026-12-11 |
| 5 | Live test path 2a–2h (+ app: heartbeat 5 s, status poll skip) | 2 | 5a ✅ 2026-12-11 (2c, 2d, lock queue, room without questions); 5b ✅ 2026-12-12 (2g, student locks + questions cache); 5c ✅ 2026-12-12 (one attempt lookup, 2f); 5d ✅ 2026-12-12 (2b session cache, own roster row, Tests tab fix); 5e ✅ 2026-12-12 (2e: heartbeat 10 s, status skip, 25 s "seen" window); **next: the KVM 4 move + load test there** |
| 6 | Read caches | 6 | |
| 7 | AI pre-generation + queue (+ app polling) | 7 | |
| 8 | PDF queue + pdf-worker (+ app `queued` stage) | 8 | |
| 9 | Rate limits + monitoring | 9 | |
| — | Web replicas: only after the VPS has 2+ cores | 3 | waiting on hardware |

### What Step 1 added (in `papers/`)

| File | What it is |
|---|---|
| `src/lib/infra/config.ts` | **Every server-dependent setting, read from env.** Defaults suit the KVM 1. Changing server = changing `.env`. |
| `infra.env.example` | Every setting, with KVM 1 / KVM 4 values. Add the lines you need to `.env`. |
| `src/lib/infra/redis.ts` | The cache and queue connections. They fail fast; only the very first connect is waited for (`whenReady`). |
| `src/lib/infra/cache.ts` | `cached(key, ttl, load)`, `forget()`, `version()` / `bumpVersion()`. It fails open to MongoDB, and concurrent misses share one load. |
| `src/lib/infra/queues.ts` | `enqueue()` and `enqueueOr(…, inline)`: when Redis can't take a job, the work runs in the request as before. Also `waitForJob()` and `queueCounts()`. |
| `src/lib/infra/live-load.ts` | Students in a test now and about to start (read-only Mongo queries). |
| `src/lib/infra/presence.ts` | Each worker's "I'm alive" note, read by `/api/health`. |
| `src/worker/main.ts`, `registry.ts`, `guard.ts` | The worker:<br>- `WORKER_QUEUES` picks its queues;<br>- each job name has a handler in `registry.ts`;<br>- the guard holds `HEAVY_QUEUES` while ≥ `LIVE_TEST_PAUSE_AT` students are in a test;<br>- it shuts down gracefully on SIGTERM. |
| `src/app/api/health/route.ts` | `GET /api/health` → `{ok:true}`. With `?detail=1` (admin key): Mongo, both Redis, workers, queues, live students. `&ping=1` sends a job through a worker and back. |
| `scripts/build-worker.mjs` | Bundles the worker into `dist/worker.js` (`npm run build:worker`). |
| `Dockerfile`, `docker-compose.yml` | The image includes the worker. Compose adds `worker`, `redis-cache` (LRU, no disk) and `redis-queue` (noeviction, AOF): password required, no host ports, memory limits, worker on lower CPU priority. |
| `tests/infra-*.test.ts` | 23 tests: settings, Redis down, live load + guard, and real Redis (`TEST_REDIS_URL`). |

### What Step 1b changed (the shared KVM 4)

| File | Change |
|---|---|
| `src/lib/infra/config.ts`, `docker-compose.yml` | Defaults now suit the KVM 4 shared with Ollama: mail 4, push 4, xp 8, tests 4, **ai 1**, pdf 2 at once; `HEAVY_QUEUES=pdf,ai`; `LIVE_TEST_PAUSE_AT=50`; worker 1g, redis-cache 512mb, redis-queue 256mb. The KVM 1 values are one column over in `infra.env.example`. |
| `docker-compose.yml` | New `mongo` and `ollama` services behind **profiles**: they start only with `COMPOSE_PROFILES=mongo,ollama` in `.env`, so the KVM 1 deployment is unchanged. Both bind to 127.0.0.1 only. CPU priority: web and mongo 1024, redis 512, worker 256, **ollama 128 and at most 3 cores**. |
| `src/lib/ai-learning/explain.ts` | `AI_LEARNING_OLLAMA_THREADS` sets Ollama's `num_thread` (3, matching its 3-core cap). One-word hosts such as `ollama` (Compose service names) count as private, so `http://ollama:11434` is allowed. |

### What Step 2 added

| File | What it is |
|---|---|
| `src/lib/mail-jobs.ts` | `sendWelcome`, `sendInvitation`, `sendCodeMail` and the worker handlers. Each queues the email when a worker runs `mail`, otherwise sends it in the request as before. |
| `src/lib/infra/seal.ts` | AES-256-GCM for job data (key derived from `JWT_SECRET`). Redis only ever holds the sealed email, password or code. |
| `src/lib/push.ts` | `pushToUsers` goes through the `push` queue; callers are unchanged. A retry resumes after the last 100 phones sent, so nobody is notified twice. A `receipts` job 15 min later forgets uninstalled phones. |
| `src/lib/infra/presence.ts`, `queues.ts` | `enqueueOr` queues only when a **live worker runs that queue**. With Redis up but the worker down, the work runs in the request, so an OTP is never stuck. |
| `src/worker/main.ts` | The `mail` queue is limited to `MAIL_PER_MINUTE` (20) across all workers, for Gmail. |
| API responses | `emailSent` is now **true when sent or queued** (old app builds keep working), plus a new `emailStatus: sent / queued / failed`. A queued email that fails in the end sets `invitationStatus: send_failed` ("Email Not Sent" + retry in the app). |
| `pcmb-paper/src/services/tuition-api.ts`, `tuition-students.tsx` | Reads `emailStatus` and says "on its way" for a queued email. |
| `tests/mail-push-queues.test.ts` | 11 tests: sealing; push resume, retry rules and receipts; and, against real Redis + throwaway Mongo, queued welcome / invitation / code emails with success and permanent failure, plus the "no worker → inline" path. |

### What Step 3 added

| File | What it is |
|---|---|
| `src/lib/test-jobs.ts` | The `tests` queue's jobs:<br>- `close` at closesAt: `completionReleased`, so the results are marked released and every later read skips the lock. Kept open by an extension or a suspension, it looks again at the next extended deadline (or in 10 min), for up to a day.<br>- `deadline` at each attempt's deadline: `finalize(…, expiryOnly)`, re-checked under the room lock. An extended deadline puts it off.<br>- `remind` 10 min before opensAt, only with `TEST_REMINDERS=true`.<br>- `sweep` every 10 min (a BullMQ job scheduler): adds any of these that is missing, e.g. after Redis was lost, or for tests set before this deploy. |
| Hooks | Create → close (+ remind). Edit → both replaced. Close now → close at once, reminder removed. Cancel → both removed. Start → deadline. Teacher extend / resume / finalize → deadline replaced or removed. Scheduling never fails a request. |
| `src/lib/engagement/rules.ts` | `testEngagements` (End Test, results release) adds one `xp` job per attempt in one round trip (`enqueueManyOr`), with jobId = the XP key. Expiry, teacher-finalize and visibility awards use `testEngagementLater`. **Submit stays inline**: its response shows the XP. |
| `src/lib/infra/queues.ts` | `schedule` / `unschedule` (by fixed id; replace drops a waiting job first), `enqueueManyOr`, `repeatEvery`. |
| `tests/test-jobs.test.ts` | 9 tests on real Redis + **standalone** Mongo (the production lease lock): XP once per student through the worker, inline with no worker, deadline submit, extension postpones the deadline and the close, on-time close and release, reschedule and cancel, reminder flag, sweep. |

**New notifications are off** until you decide: `TEST_REMINDERS=true` sends "Starting soon" 10 min before a test, and `TEST_RESULTS_PUSH=true` sends "Results are out" to those who wrote it.

Rules for whoever works on this:
- Do one step at a time, and measure with the simulator before and after any exam-path change.
- Tick the checklist in §7.
- Add a line to the session log (§8).
- Never write the production Mongo URI or password into this file or any repo file.
- `.env.local` in `papers/` points at the **production** database. Test with a throwaway local Mongo, never with `.env.local`'s.

---

## 0. Production facts and decisions

### Facts

| | |
|---|---|
| App + Mongo | **Today: one Hostinger KVM 1 VPS, 1 vCPU and 4 GB RAM.** The backend (`papers`, port 3010) and MongoDB both run in Docker on it. The image is built on the dev machine, pushed to the registry and pulled on the VPS. **Moving (decided 2026-12-11) to the KVM 4 that runs Ollama**, so all three share one box (runbook in §9.1). |
| Public address | The app calls `https://quest.exponentor.com` (`pcmb-paper/src/lib/config.ts:8`). DNS points straight at the VPS (no CDN). **nginx 1.24 on the Ubuntu host** does TLS and forwards to port 3010 (from the `Server` response header, 2026-12-09). |
| MongoDB | **Standalone** (confirmed). It moves onto the Docker network with the KVM 4 (§9.1). |
| AI model box | **A separate VPS** for now, KVM 4: 4 vCPU, 16 GB RAM, 200 GB disk, no GPU. Ollama runs there with `qwen3.5:4b-q4_K_M` (about 3.5 GB loaded), reached over Tailscale. The app and Mongo move onto this box. |
| Target | **500–1,000 students in one live test** |

### Decisions log

| Date | Decision |
|---|---|
| 2026-12-09 | Mongo stays the source of truth. Redis holds caches and queues only. |
| 2026-12-09 | The live test path (Phase 2) comes before everything else except measuring and setup. |
| 2026-12-09 | **The exam heartbeat gets slower:** the network send goes from 2 s to **5 s** (Phase 2e). The 10 s grace period stays. The local AppState check stays at 2 s, and leaving or returning to the app is still reported at once. |
| 2026-12-12 | **Changed by the user: heartbeat every 10 s** (not 5 s), retried 2 s after a failure (a failure blocks the exam). The status poll skips while a heartbeat answered in the last 15 s. The server counts a phone as seen for 25 s (`VISIBILITY_SEEN_MS`). The 10 s grace for leaving the app is unchanged. |
| 2026-12-09 | ~~AI generation runs on its own VPS, so it never competes with live tests for CPU.~~ Superseded 2026-12-11. |
| 2026-12-11 | **API, MongoDB and Ollama share one KVM 4** (4 vCPU, 16 GB). So Ollama must never take the students' CPU: it runs at the lowest CPU priority with a hard 3-core cap and 3 threads, and the `ai` queue is "heavy" (it takes no new jobs while 50+ students are in a test). RAM: Ollama 6 GB, Mongo 4 GB (2.5 GB cache), worker 1 GB, Redis ~1 GB, API and OS the rest. |
| 2026-12-11 | **MongoDB stays standalone** (no replica set). Measured (§5): with transactions the room lock does worse, not better: requests hang until the phone gives up (30 s) instead of a 503 after 10 s, from 50 students on. |
| 2026-12-11 | `emailSent` means "sent or queued", so old app builds never show a false "could not send". `emailStatus` gives new builds the detail. |

What the facts mean:
- **One CPU core is the hardest limit.** Next.js, Mongo and Chrome (PDFs) share it; see §1.6.
- **The lease lock is what runs in production today.** With standalone Mongo, `withTestLock` uses the lease path (`lib/test-lock.ts`). Each room is held by polling `updateOne` calls, and a request that waits 10 s gets **503 "This test is busy"**. A failed run inside the lease is not rolled back.
- **Mongo shares the VPS with the app.** The app reaches it over the Docker network only, with no public port, and its password is rotated during the move (§9.1).
- **Workers can run.** Long-running worker containers work on the VPS. They use the same image with a different command, so the build → push → pull flow is unchanged.
- **Explanations must be generated ahead of time.** 4 CPU cores generate one explanation at a time, a minute or more each: tens per hour at most. With hundreds of students, pre-generation is the main strategy and the live queue only fills gaps.

---

## 1. What the analysis found

### 1.1 The live test path funnels everything through one document

During a test, every student's phone sends:

| Call | How often (per student) | Work on the server per call |
|---|---|---|
| `POST /api/tests/:id/visibility` (heartbeat) | every **2 s** (`pcmb-paper/src/screens/student/exam-visibility.ts:3`) | 6 reads before the lock, then a locked update of the attempt. The whole test, with every question and solution, is loaded twice. |
| `GET /api/tests/:id/status` | every **5 s** (`test-runner.tsx:614`) | 7 reads, whole test loaded once |
| `PUT /api/tests/:id/answers` | after answer changes | the same reads plus a locked update |

Where the 6–7 reads come from:
- `requireUser`: User and Tuition (`lib/auth.ts`).
- `testFor`: the full TestRoom, `accessOf`, and `hydrateCompletion` (`lib/tests.ts`).
- `requireTestAccess`: runs `accessOf` a second time.
- `currentAttempt`.

Every attempt change takes `withTestLock` on the **TestRoom document** (`lib/test-lock.ts`), so the whole room is one queue. On standalone Mongo, each locked operation makes about 5 sequential database round trips while it holds the room. Every waiter polls Mongo every 25–75 ms.

| Students in one test | Requests/s | Reads/s | Lock attempts/s on one document | Full test loads/s |
|---|---|---|---|---|
| 100 | ~70 | ~500 | ~50 + saves | ~120 |
| 500 | ~350 | ~2,500 | ~250 + saves | ~600 |
| 1,000 | ~700 | ~5,000 | ~500 + saves | ~1,200 |

These figures are counted from the code. My estimate is that one room manages tens to low hundreds of locked operations a second, so 500+ students overload it. Phase 0 measures the real ceiling.

**The Next.js server is one Node process, so one CPU core.** It also turns each full test document into a mongoose object many times a second. Even with the lock fixed, hundreds of requests a second needs more than one process.

**Before the test starts:**
- Every student opening the Tests tab calls `GET /api/tests`. That call loads up to **200 tests with all their question text** (`tests/route.ts:40`), only to count the questions.
- Pressing Start makes a locked operation per student, all at the same moment.

**At the end:** hundreds of submits and expiry scorings land in the last minute, all locked on the same room.

### 1.2 Slow work runs inside HTTP requests

| Work | Today | Problem |
|---|---|---|
| Question paper / Smart PDF (`api/question-paper-pdf`) | Chrome renders inside the request, up to 80 s | At most 4 per server, then a 503 "busy" (`render.ts:25`). The phone waits up to 150 s. |
| AI explanations (`lib/ai-learning/explain.ts`) | One generation at a time per server process (`:32`) | The phone waits up to **330 s** on one HTTP request. Queue, throttle and cache are in memory only. |
| Welcome / invitation emails | SMTP inside the request (`tuition/students/route.ts`) | Adding students waits on Gmail. |
| OTP emails (verify / reset) | SMTP inside the request (`lib/email-codes.ts`) | A slow SMTP server means a slow login screen. |
| Push notifications | Expo API inside the request (tests, announcements, enrollment, join requests, timetable, progress) | A new test for 1,000 students is 10 Expo calls while the teacher waits. |
| XP at End Test / results release | one award after another for every attempt (`engagement/rules.ts:110`) | 1,000 students means 1,000 sequential award writes inside one request. |
| Paper upload extraction | PDF parsing in the request, at most 2 at once (`papers/upload/route.ts:31`) | Admin only, rare. |

### 1.3 Nothing happens on time: "the next request does it"

The server has no timers (`lib/attempts.ts:16`). That comment dates from the old Vercel hosting. An expired attempt is scored, and a closed test's results are released, only when someone opens something. Read paths therefore take room locks: the student test list, analysis and overviews all decide releases under the lock (`lib/test-completion.ts`).

### 1.4 Read-mostly data is recomputed on every request

- `/api/filters` aggregates the **whole questions collection** on every call, and it needs no login (`api/filters/route.ts:36`).
- Make PDF options run 3 aggregations and a count (`lib/makePdfBank.ts` `scopeOptions`).
- Dashboards and overviews recount whole collections (admin, tuition, teacher, student).
- Analysis of a test whose results are already released can never change, but it is recomputed every time.

### 1.5 In-process state blocks running more than one server

These live in one Node process's memory:
- the explanation queue, cache, throttle and in-flight map;
- the render queue and its counter;
- the 64 MB figure cache (`figures.ts:15`);
- the upload counter.

With several web containers each would have its own copy. Three replicas would mean three Ollama generations and up to 12 Chromes at once.

### 1.6 The app server has one CPU core

The backend, Mongo and every PDF render share **1 vCPU and 4 GB RAM**.

- **Today's ceiling:** each exam request costs CPU for Next.js, for 7+ Mongo queries and for turning the full test document into a mongoose object, twice. My rough estimate is that one core serves somewhere around **100 students** before requests start to queue. Phase 0 measures the real number.
- **After Phase 2:** with heartbeats at 5 s, fewer reads and no full-document loads, my rough estimate is **a few hundred** students. Start and submit rushes leave no headroom.
- **A PDF during a test:** Chrome rendering a teacher's PDF takes the same core the students need.
- **More web processes (Phase 3) don't help on one core.**
- **Memory:** Mongo's default cache alone would take about 1.5 GB of the 4 GB. Every new container (Redis, worker) needs an explicit memory limit.

**Recommendation: upgrade the app VPS before the first 500+ student test.**
- **KVM 4** (4 vCPU, 16 GB) matches the target.
- **KVM 2** (2 vCPU, 8 GB) is the smallest worth considering.
- The other route is moving Mongo to its own server.

**Decided 2026-12-11: move the app and Mongo onto the existing KVM 4, next to Ollama.** What that means for capacity:
- Outside tests, Ollama may use 3 of the 4 cores, but only when nothing else wants them (CPU priority 128 against the API's 1024).
- During a test, no new AI or PDF job starts once 50+ students are in it. An explanation already generating finishes, at the lowest priority.
- Explanations asked for *in the request* (until Phase 7 moves them to the `ai` queue) still reach Ollama directly, but get CPU only after the API and Mongo.
- Phase 3 (web replicas) becomes possible: 2 replicas leave a core for Mongo and one for Ollama. Decide with the Phase 0 simulator.

The software phases are still needed on any hardware, because more cores don't remove the single room lock. But hardware is what turns "a few hundred" into "1,000".

---

## 2. Target setup

```
 phones (pcmb-paper)
        |  https://quest.exponentor.com
        v
 nginx on the VPS host (TLS, already there) --> upstream: ports 3010, 3011, 3012
                                |
                  +-------------+-------------+
                  v             v             v
               web #1        web #2        web #3       (same image, `node server.js`)
                  |             |             |
                  +------+------+------+------+
                         |             |
                         v             v
                  redis-cache     redis-queue  <----- worker      (same image, `node dist/worker.js`)
                  allkeys-lru     noeviction, AOF <-- pdf-worker  (Chromium, concurrency 1-2)
                         |             |          <-- ai-worker   (concurrency 1) ----+
                         +------+------+                                              |
                                v                                                     | private network
                  MongoDB (standalone today, Docker network only)                     | (as today)
                                                                                      v
                                                              Ollama on the KVM 4 VPS (separate)

 Everything except Ollama runs on the app VPS. Three web replicas only once it has 2+ cores; on KVM 1 there is one.
```

### Ground rules for every phase

1. **Mongo stays the source of truth.** Redis holds copies, counters and queues. Answers, scores and attempt state are never kept only in Redis, so a Redis crash can never lose a student's answer.
2. **Caches fail open.** If Redis is down or unset, the code reads Mongo exactly as it does today. `explanation-store.ts` already follows this rule.
3. **Every job is idempotent with a deterministic `jobId`**, for example the XP key, `test:<id>:close` or the explanation cache key. Retries and duplicate enqueues are then harmless.
4. **No secrets in plain job data.** The welcome email carries the initial password and OTP emails carry the code. Encrypt those fields (AES-GCM, key from env) and use `removeOnComplete: true`. Redis needs a password and never gets a public port.
5. **Two Redis instances.** BullMQ needs `noeviction`. A cache needs LRU eviction, which on a shared instance would silently delete jobs.
6. **Behavior changes go behind an env flag** and keep the old path, so a phase can be switched off without a deploy.
7. **Never import Redis in `middleware.ts`.** It runs on the edge runtime. Redis is used only from Node-runtime routes and the workers.
8. **Old app builds must keep working.** Every API change stays backward compatible, because phones update slowly.

---

## 3. The phases (in this order)

### Phase 0: Measure first

Goal: the real ceiling on today's code, and numbers to beat. Nothing in the app changes.

1. Add a debug-only (`QUEST_PERF=1`) per-request timer and Mongo command counter in `route()` (`lib/http.ts`): route, ms, DB operations, lock waits.
2. Write a load script, `papers/scripts/load/exam-sim.mjs`.
   - It seeds a tuition, a batch, N students and a test into the **local** database (`npm run dev:local` uses standalone Mongo, the same as production).
   - It mints tokens with the local secret, so no 1,000 bcrypt logins are needed.
   - Each simulated student runs the real app pattern: Tests tab → start (all within a few seconds) → a heartbeat every 2 s → status every 5 s → an answer every ~20 s → submit.
   - `--heartbeat 5` simulates the slower app from 2e.
   - Like `e2e-local-flow.mjs`, it refuses to talk to anything but localhost.
3. Run it against a **production build** at 100, 300, 500 and 1,000 students. Record p50/p95 per endpoint, 409/503 counts, lock waits and server CPU.
   - **Emulate the KVM 1:** run the built image and Mongo in Docker, both pinned to the same single core (`cpuset: "0"`), with memory limits totalling ~3.5 GB and `--wiredTigerCacheSizeGB 1`.
   - The simulator runs outside those containers, on the other cores.
   - Run again with 4 cores to see what an upgrade buys.
4. Measure:
   - a real test's document size (`Object.bsonsize`);
   - Make PDF and Smart PDF times;
   - the time to make one explanation on the KVM 4.

**Done when:** the baseline table (§5) is filled in, including the student count at which today's code starts failing.

### Phase 1: Infrastructure and Mongo hardening (no app behavior change)

**Redis and workers**
1. Add the dependencies `ioredis` and `bullmq`.
2. Add `src/lib/redis.ts` with two clients from `REDIS_CACHE_URL` / `REDIS_QUEUE_URL`, cached on `global` like `db.ts`. If unset, Redis features are off.
3. Add `src/lib/cache.ts`:
   - `cached(key, ttlSeconds, load)`: JSON values, fail-open, and single-flight, so 1,000 identical misses cause one Mongo read.
   - `bumpVersion(name)` for version-key invalidation.
   - Every key prefixed `quest:`.
4. Add `src/lib/queues.ts` (queue names, typed `enqueue()`, default job options) and `src/worker/main.ts` (workers, graceful SIGTERM shutdown).
   - The worker is bundled with esbuild into `dist/worker.js` in the Dockerfile.
   - It ships in the same image, so it goes through the same build → push → pull you do today.
5. Extend `docker-compose.yml`:
   - `redis-cache` and `redis-queue` (password, AOF on the queue, no public ports);
   - a `worker` service;
   - memory limits for each container. KVM 1 budget:
     - Mongo: `--wiredTigerCacheSizeGB 1`, container ~1.5 GB;
     - web: 768 MB;
     - redis-cache: `maxmemory 128mb`;
     - redis-queue: `maxmemory 64mb`;
     - worker: 256 MB;
     - the rest for the OS and Chrome spikes.
   - Add a 2 GB swapfile on the VPS if there is none, so a spike slows down instead of the kernel killing Mongo.
6. Add Bull Board inside the worker container, on an internal port reached over an SSH tunnel.

**Mongo (same VPS)**

7. Put the app and Mongo on one Docker network. The app connects with the service name (`mongodb://…@mongo:27017/…`).
8. Mongo gets no public port mapping. Use an SSH tunnel for admin tools like Compass. Rotate the password.
9. Take a backup (`mongodump`).
10. **Decide on a single-node replica set.** Restart `mongod` with `--replSet rs0` and a `keyFile` (needed with auth), then run `rs.initiate()`.
    - The data stays.
    - The app then gets real transactions with rollback instead of the polling lease. The code already supports both (`test-lock.ts`).
    - Decide with the Phase 0 simulator: run it once in each mode.

**Done when:**
- a health route shows both Redis connections OK;
- a no-op job round-trips;
- the app still works with Redis stopped;
- Mongo has no public port.

### Phase 2: The live test path (must be done before a 500-student test)

**2a. Test content in Redis.** Once a test opens, its questions can't change: the PATCH refuses at `tests/[id]/route.ts:100`.
- Cache `test:<id>:content`: the questions plus the answer key, with the student-safe question list pre-built. Keep it for the test window plus a day.
- `testFor` and `claim()` in `test-lock.ts` load the room **without** `questions` (projection) and attach the cached copy.
- Scheduled, still-editable tests keep reading Mongo.

**2b. Session cache.** Cache the User + Tuition reads in `requireAccount` as `session:<userId>`, TTL 30 s.
- One helper, `forgetSession(userId)`, is called at every place that changes:
  - a user's `active`, `role`, `tuitionId`, `batchId`, `tokenVersion`, password or `mustChangePassword`;
  - a tuition's `active` flag.
- There are about 22 such write calls in 12 files.
- The promise in `auth.ts` ("takes effect at once") holds through the explicit deletes. The TTL is only the safety net.

**2c. Stop doing the same check twice.** `accessOf` runs in `testFor` and again in `requireTestAccess`. Pass the first result through.

**2d. Heartbeat fast path (the biggest single win on the server).** A heartbeat that says only "still visible, nothing new" doesn't need the room lock: visible, no interruptions, same `clientId`, next `sequence`, same `resumeVersion`, attempt in progress, before its deadline.
- **Option A (Mongo only, do this first):** one conditional single-document update on the attempt. The filter covers clientId, sequence, resumeVersion, `submittedAt: null` and `suspendedAt: null`. Anything that doesn't match falls through to today's locked path unchanged.
- **Option B (Redis mirror):** a Lua script keeps `lastSeenAt` and `sequence` in Redis, and Mongo is written only on change. Use it only if the numbers show the attempt writes are still the bottleneck.
- The flag is `EXAM_HEARTBEAT_FASTPATH`.
- Keep green: `phase2b-secure-exam.test.ts`, `phase2-individual-controls.test.ts` and `release-decisions*.test.ts`.
- Add new race tests: teacher end, extend and resume racing a stream of heartbeats.

**2e. Slower heartbeat and one status source (app change, decided 2026-12-09).**
- In `pcmb-paper/src/screens/student/use-exam-visibility.ts`, split the timer:
  - `background.sync()` stays every 2 s. It is a local check with no network.
  - `tracker.flush()` sends every **5 s** instead of 2 s (a new constant next to `HEARTBEAT_MS` in `exam-visibility.ts`).
  - Leaving and returning to the app still send immediately through `lose()` / `gain()`.
- The 5 s status poll (`test-runner.tsx:614`) skips itself when a heartbeat answered in the last 6 s. The heartbeat response already carries the attempt status, which `useExamVisibility` hands to `applyStatus`.
- The server needs no change: nothing there assumes 2 s. The grace period (`VISIBILITY_GRACE_MS`, 10 s) still covers two heartbeats.
- Effect at 1,000 students: about **200 requests/s instead of ~700**. Old app builds keep sending every 2 s and still work.
- Check `phase2b-secure-exam.test.ts` and the app's visibility tests.

**2f. Pre-test rush.** `GET /api/tests` and the student overview should load test summaries without question text. Use a stored question count or a `$size` projection. Cache the result per batch for a few seconds.

**2g. Per-attempt locking (likely needed at 1,000).**
- After 2a–2f, the remaining locked operations are starts, autosaves, submits and expiry scoring. Starts and submits all land at the same moments.
- If the simulator still shows the room lock saturating, student actions take a lock on **their own attempt** and only teacher actions take the room lock.
- This changes the core exam guarantees in `test-lock.ts`, so it gets a written design note and race tests before any code.

**2h. Teacher monitor.** Each teacher screen polls every 15 s, and each poll can score expired attempts. Cache the monitor snapshot for 3 s so several teachers and tabs share one computation.

**Done when:** the simulator at 500 and 1,000 students (heartbeat 5 s), on the CPU and RAM production will have, runs with no 503s, p95 under the target agreed after Phase 0, and far fewer lock waits than the baseline.

### Phase 3: More than one web process

**Only once the app VPS has 2 or more cores** (§1.6). On KVM 1 this phase is skipped.

1. The host's nginx already does TLS for `quest.exponentor.com`. Its `proxy_pass` to port 3010 becomes an `upstream` of **N web replicas** on ports 3010, 3011, … No new load balancer container is needed. N = cores − 1, leaving a core for Mongo and Redis.
2. Until Phases 7 and 8 move them to workers, nginx sends `/api/question-paper-pdf` and `/api/ai-learning/*` to **one** replica. The in-memory PDF and AI queues then still limit the whole server, not each replica.
3. Move the upload counter into Redis.

**Done when:** the simulator at 1,000 students spreads over the replicas, and the PDF and explanation limits still hold server-wide.

### Phase 4: Scheduled test jobs and the XP queue (BullMQ delayed jobs)

Things happen on time instead of "on the next request". The jobs call the same locked functions the requests use, so correctness stays with the existing lock. If the worker is down, behavior is exactly today's.

| Job (jobId) | When | Does |
|---|---|---|
| `test:<id>:warm` | opensAt − 2 min | fills the 2a content cache, so the opening rush hits Redis |
| `test:<id>:remind` | opensAt − 10 min | push "Test starts in 10 minutes" (product decision) |
| `attempt:<id>:deadline` | each attempt's deadline + a few s | `finalize(..., expiryOnly)`, so the monitor shows auto-submitted on time, spread out instead of in one burst |
| `test:<id>:close` | closesAt | `completionReleased`: scores what's left and marks `resultsReleasedAt`; then push "Results are out" and enqueue XP |

- When a teacher reschedules, extends, resumes or ends a test, remove and re-add the jobs by jobId.
- After `resultsReleasedAt` is set on time, every later read takes the `marked()` fast path (`test-completion.ts`) and skips the lock.
- **`xp` queue:** `testEngagements` becomes one job per attempt, with jobId = the XP key. End Test returns at once instead of after 1,000 sequential awards.

### Phase 5: Notifications queue (email + push)

**`mail` queue**
- Welcome email and resend invitation:
  - The API sets `invitationStatus: "pending_send"` and enqueues.
  - The worker sends and sets `sent` or `send_failed`. Those fields already exist.
  - The password field is encrypted (rule 4).
- OTP codes: enqueue at high priority. The 60 s resend rule and the hourly cap stay. On the final failure the code row is deleted, as today.
- Retries: 5, with exponential backoff. A rate limiter keeps sending under Gmail's SMTP limits.

**`push` queue**
- Callers: `tests/route.ts`, `announcements/route.ts`, `enrollment.ts`, `join-requests/route.ts`, `timetable.ts`, `batches/[id]/progress/route.ts`.
- One job per 100 tokens.
- New: a delayed job 15 min later reads Expo's push receipts and removes dead tokens.

**App change (small):** `tuition-students.tsx:294`, `:549` and `:1001` treat `emailSent: false` as a failure. They should accept "queued", since the "Awaiting Send" label already exists.

### Phase 6: Cache the read-heavy data

| What | Key / invalidation |
|---|---|
| `/api/filters`, Make PDF `options` and question pages, PYQ chapters/topics, `/api/syllabus`, `/api/textbook` | Key includes the `bank` version. `bumpVersion('bank')` on paper upload/delete, question PATCH/DELETE, and from the Vedclass load script. A 6 h TTL is the safety net. |
| Analysis and results of a **released** test | Keyed by test id + `resultsReleasedAt`. Released results never change. |
| Admin / tuition / teacher / student overviews, dashboard counts | TTL 30–60 s |
| Tuition name and logo (`publicUser`, the PDF logo) | TTL plus delete on profile/logo change |

### Phase 7: AI explanations, pre-generated first and then queued

Ollama runs on its own KVM 4 VPS with 4 CPU cores. That is tens of explanations an hour, so:

1. **Pre-generate.** Turn `scripts/ncert/explain-batch.mts` into a BullMQ producer at **low priority**.
   - It fills `ai_topic_explanations` for every syllabus topic × 3 modes (level-neutral).
   - Ollama is on its own machine, so it can run around the clock without slowing tests.
   - Most student requests then hit the store and return instantly, as `explain()` already does.
2. **Queue the misses.**
   - When the store has nothing, `POST …/explain` enqueues `ai-explain` with jobId = hash of the existing cache key. Students asking the same topic share one generation.
   - The API answers `202 { jobId, position }`, and `GET …/explain/jobs/:id` returns state, position or the result.
   - The `ai-worker` (on the app VPS) runs **concurrency 1** against Ollama over the private network. Live requests always come before the batch.
3. **Limits.** The per-student throttle moves to Redis. A daily cap per student comes on top, because capacity is tens per hour.

**App changes:**
- `features/ai-learning/api.ts:84` handles the 202, polls every 3 s and shows "You're #3 in line".
- Older app builds keep working: without a new `Prefer: async` header, the API waits on the job (up to 300 s) as today.

### Phase 8: PDF queue (Make PDF, Smart PDF, question paper)

**Flow:**
- `POST` still validates the body, checks the tuition and loads the logo in the API.
- It then enqueues `pdf` with jobId = hash(tuitionId + body). The same paper requested twice renders once.
- The API answers `202 { jobId }`.

**Workers:**
- A `pdf-worker` container holds Chromium, with concurrency 1–2 and a memory limit in compose.
- Web replicas no longer run Chrome, so a Chrome crash can't touch the API, and the pinning from Phase 3 can be removed.
- On a 1–2 core VPS, the PDF queue **pauses while a large test is live** (the Phase 4 open and close jobs pause and resume it). A teacher's PDF then never takes CPU from students; it is ready shortly after the test.

**Results:**
- The finished PDF is stored in Mongo (StoredFile / GridFS with a TTL, say 24 h) or on a volume, not in Redis.
- Status and download are separate GETs.
- A layout failure (today's 422) becomes a failed job carrying the same issue list.

**Figure cache:** it moves from process memory (`figures.ts`) to redis-cache.

**App changes:**
- `services/question-pdf.ts` already has `making` and `downloading` stages; add `queued`.
- The My PDFs screen can list finished jobs.

### Phase 9: Rate limits and monitoring

1. Add Redis sliding-window limits:
   - login per IP (a per-account lockout exists, a per-IP limit doesn't);
   - OTP sends per IP;
   - explanations per student;
   - PDFs per tuition;
   - `/api/filters` and `/api/questions` per IP.
2. Watch queue depth, failed jobs, cache hit rate, Redis memory and per-container CPU and RAM, with alerts.

---

## 4. Order, risk and what needs an app release

| Phase | What | Risk | App release needed |
|---|---|---|---|
| 0 | Baseline + 1,000-student simulator | none | no |
| 1 | Redis + worker infrastructure, Mongo hardening | low (Mongo restart: plan a quiet hour) | no |
| 2 | Live test path | **high**: exam guarantees | yes for 2e (heartbeat 5 s, status poll); the rest no |
| 3 | Web replicas behind nginx on port 3010 | low | no |
| 4 | Scheduled test jobs + XP queue | medium | no |
| 5 | Mail + push queues | low | small (`emailSent` handling) |
| 6 | Read caches | low | no |
| 7 | AI pre-generation + queue | medium | yes, old builds stay compatible |
| 8 | PDF queue | medium | yes |
| 9 | Rate limits + monitoring | low | no |

**Before the first 500+ student test:**
- phases 0–4 at least;
- the app release with 2e in students' hands;
- an app VPS with more than 1 core (§1.6).

What stays out of Redis on purpose:
- student answers and attempt state (no write-behind);
- PDFs and other large files (Mongo or a volume);
- anything Mongo must enforce: unique keys and the exam locks, until 2g decides otherwise.

## 5. Baseline numbers (filled in by Phase 0)

| Metric | Phase 0 (today) | After phase … |
|---|---|---|
| Students at which today's code starts failing | **~30–50 in one test** (KVM 4 emulated, 4 cores): fine at 20 (p95 < 0.7 s); slowing at 30 (heartbeat p95 2.8 s, 1% busy errors); failing at 50 (heartbeat p50 10.4 s, 61% busy) | |
| Heartbeat p95 @500 / @1,000 | 15.4 s / 30 s (most fail: 36% / 52% busy, the rest time out) | |
| Status p95 @500 / @1,000 | 16.0 s / 30 s | |
| 503 / 409 count in a 1,000-student start rush | 3,538 × 503 and 1,419 timeouts in 4,974 start calls; **17 of 1,000 students got in**. 0 × 409 | |
| Lock waits per second @1,000 | Not meaningful: so few got in. At 100: ~3–4 tries per locked request, wait p95 6.4 s; ~2.6 successful locked operations/s (13/s at 20 students) | |
| Mongo ops/s @1,000 | ~10 per request outside the lock, 60–120 per locked request (mostly polling for the lock) | |
| Web server CPU @1,000 | ~1 core (avg 110%) of 4: one Node process. MongoDB under 1 core. The other 2 cores idle | |
| Standalone vs single-node replica set (same run) | Replica set worse: @50 only 1 of 50 submits answered; @100/300 almost all time out. **Stay standalone** | |
| Test document size (90 questions) | 128 KB for 60 questions of ~600 + 1,200 chars, so ~190 KB for 90 (estimate; the live DB was not read) | |
| Make PDF / Smart PDF time (100 questions) | not measured yet (needs the question bank) | |
| One explanation on the KVM 4 | not measured yet (on the KVM 4 itself, after the move) | |

### Step 5a (2026-12-11): what it changed

Changes: the heartbeat fast path (2d), reads lock only when something is due, one lease poller per process (an in-memory queue per room), the hot routes load the room without its questions, one access check instead of two (2c). Same simulator, 4 cores, 2-minute runs:

| Students (2 s heartbeat) | Baseline: submitted / errors | 5a, 1 web process | 5a, 3 web processes |
|---|---|---|---|
| 100 | 45 / 2,159 | **100 / 0** (heartbeat p95 233 ms, status p95 196 ms) | not run |
| 300 | 39 / 2,586 | 243 / 2,399 | 249 / 1,498 |
| 500 | 30 / 2,829 | 232 / 3,303 | 322 / 3,388 |
| 1,000 | 17 / 3,624 + 1,847 timeouts | 504 / 3,468 + 1,122 timeouts | 345 / 5,583 |
| 1,000, 5 s heartbeat | — | 499 | 389 |

Status checks give no errors at any size now (they no longer lock). What fails from ~300 up is what still takes the room lock: the start rush, answer saves, submits and each student's first heartbeat. The lock gets through ~7–10 operations/s: each holder makes ~6 sequential DB calls and loads the full room with its questions. With 3 web processes the handoff between them goes back to polling the lease, so more processes do **not** help (each web process used only ~77% of a core). CPU profile of one web process at 300 students: ~23% idle, Mongoose document building ~18%, MongoDB driver + BSON ~18%, GC and socket writes ~18%, Next.js ~5%: no single hotspot.

**So for 500–1,000:** per-attempt locking (2g) is required, not optional. Phase 3 (more web processes) only pays after it.

### Step 5c (2026-12-12): fewer calls per request

Status, heartbeat and answers look the attempt up once and skip the live-test completion check; the Tests tab loads no question text. A status check makes 4 database calls instead of 6.

| 1,000 students, 3 web processes, student locks | 5b | 5c |
|---|---|---|
| 2 s heartbeat (today's app): submitted | 626 | **812** |
| App change 2e: submitted | 844 | 846 |
| MongoDB CPU | ~110% | ~90% |

**Capacity, not locking, is the limit now.** The 4 cores serve ~100 exam requests/s in total, about 36 ms of CPU per request across web and MongoDB. 1,000 students on today's app offer ~750 requests/s (heartbeat 2 s, status 5 s, saves); with 2e ~250/s. So requests queue: status p50 ~13 s, and some saves time out. To be comfortable at 1,000 the offered load must come down to what the box serves, and/or the CPU per request must drop.

### Step 5d (2026-12-12): session cache, own roster row, the Tests tab

**Found:** every test the app creates has a `roster` (one row per student of its batches), but the simulator had always seeded tests without one. With a roster, each student request built all 1,000 rows as Mongoose subdocuments, and the Tests tab compared every student with every roster row (students² per request). In the start rush of 1,000 students, **every web process ran out of V8 heap and crashed**, even uncapped (one process at 2.2 GB, then `heap out of memory`, exit 139). At 500 it survived at ~940 MiB. So production before 5d would crash in a real 1,000-student test.

**What 5d changed** (commit `59dd37b`):
- **2b session cache.** `requireMember` (`lib/auth.ts`, `lib/session-cache.ts`) on status, heartbeat, answers, start, submit and the Tests tab. It reuses the user's checked fields and "tuition on" from Redis for `SESSION_CACHE_SECONDS` (30) and fails open to MongoDB. All other routes keep `requireUser` (full document, no cache). Every writer of `active`, `tokenVersion`, `role`, `tuitionId`, `batchId`, `accountStatus`, `mustChangePassword` or a tuition's `active` calls `forgetSession` / `forgetTuition`, which delete now and again 1.5 s later (a racing read can't put the old value back). The writers covered: admin user/tuition on-off and passwords, change/reset password, tuition's student and teacher edit/remove/password, batch delete, account delete, enrollment approvals, invitation resend (request and worker), `/api/tuitions/[id]`.
- **Own roster row.** Student exam routes, the Tests tab and the student home read rooms with `roster: {$elemMatch: {studentId}}` (`studentRooms` in `lib/tests.ts`), and the student lock reads only the student's row when starting. A test without a row for the student and without `accessVersion` is read again whole, so it still counts as managed. These copies are never written back (the access route `$set`s the whole roster; it doesn't use them).
- **Start/submit** use the light room plus the per-process questions cache (`withCachedQuestions`), not the whole room twice.
- **Tests tab:** the students² scan became sets. Students' lists (and the student home) skip the class-wide counts (`started`, `submitted`, `batchStudents`, `averageScore` = 0/null): the app shows them on teacher and tuition screens only.

**Profile** (300 students, before the change): idle ~20%, Mongoose ~17%, driver + BSON ~18%, socket writes + GC ~12%, Next.js ~5%: the same shape as 5a (`scripts/load/results/step5d-profile-300.txt`).

**Measured** (student locks on, cache Redis on, 2 min of writing; reports `scripts/load/results/step5d-*`):

| Run | 5c | 5d |
|---|---|---|
| 150 students, 1 web: web + MongoDB CPU at the same load | 162% | 129–147% (status p95 1.8 s → 0.4–0.8 s) |
| 500, 1 web, legacy test (back to back) | 496 | 497–499 |
| 500, 1 web, **real roster** | 455 | **500** |
| 1,000, 3 web, legacy test | 812 | **954** |
| 1,000, 3 web, **real roster** | **crashed** (heap) | **900** |
| 1,000, 3 web, real roster, app 2e | – | 814 (noise: 2e should do better; rerun on the KVM 4) |
| Web process memory, 1,000 students | 570 MiB → heap crash | 180–300 MiB |

The session cache alone is worth ~10–15% CPU per request: it is not visible in a saturated run, and run-to-run noise here is ±15%. What remains at 1,000 is capacity again (~110 requests/s served, ~750/s offered by today's app): heartbeats and saves time out, a few attempts end before their submit arrives. Next is cutting the offered load (2e + a longer heartbeat), then measuring on the real KVM 4.

### Step 5e (2026-12-12): heartbeat every 10 s

The app (`pcmb-paper` `706eae8`) sends a heartbeat every 10 s while they get through and 2 s after a failed one, and skips the 5 s status poll while a heartbeat answered in the last 15 s. The backend (`papers` `273492a`) counts a phone as seen for 25 s. Offered load at 1,000 students: ~750 → ~150 requests/s. Simulator `--app-2e` now models this app.

| Real roster, student locks, cache Redis | Today's app (5d) | **10 s heartbeat** |
|---|---|---|
| 500 students, 1 web: submitted / answer save p50 | 500 / 22.7 s | 500 / **0.5 s** |
| 1,000 students, 3 web: submitted (2 runs) | 900 | **1,000 and 1,000** |
| 1,000, 3 web: failed heartbeats + saves (busy or timed out) | ~1,600 | ~240–330 (mostly in the start rush) |

**Release order:** deploy the backend first, then release the app; old app builds keep their 2 s heartbeat and still work.

How it was measured: `scripts/load/exam-sim.mts` against the production image in `scripts/load/compose.yml` (web + MongoDB 7.0 pinned to 4 cores of a 12-core dev PC, Docker Desktop on Windows, no Redis). Each student: Tests tab, start within 10 s, heartbeat 2 s, status 5 s, an answer ~20 s, submit in the last 30 s; 2–3 minutes of writing. Reports in `scripts/load/results/`. A dev PC core is not a Hostinger vCPU, so read the numbers as the shape, not exact limits.

**What it shows:** the room lock is the ceiling, not the hardware. Every heartbeat, status and answer takes the lock on the test document; the waiters poll MongoDB every 25–75 ms through a 10-connection pool, which starves the request holding the lock. Past ~30 students the lock's throughput collapses (13 → 2.6 operations/s), requests wait the full 10 s and get "This test is busy". The single Node process also sits at one full core. So Phase 2 is required before any large test, and a bigger box alone changes nothing.

## 6. Still open

1. ~~**Hardware for the app VPS**~~ Decided 2026-12-11: everything moves to the KVM 4 (§1.6). Phase 0 showed the lock, not the cores, is today's limit.

Resolved on 2026-12-09:
- The app VPS is a KVM 1 (1 vCPU, 4 GB).
- The TLS front is nginx 1.24 on the VPS host.

## 7. Progress checklist

**Phase 0: measure**
- [x] `QUEST_PERF=1` timer + Mongo command counter in `route()` (`lib/perf.ts`, Server-Timing header)
- [x] `scripts/load/exam-sim.mts` (seed, tokens, student loop, `--heartbeat`, report) + `scripts/load/compose.yml`
- [x] Production build run at 20 / 30 / 50 / 75 / 100 / 300 / 500 / 1,000 on 4 cores (the KVM 4). The KVM 1 run was skipped: the move is decided and 4 cores already fail at 50
- [x] Standalone vs replica set (replica set worse; stays standalone)
- [ ] Document size (estimated), PDF times, explanation time (on the KVM 4 after the move)
- [x] §5 baseline filled in (2026-12-11)

**Phase 1: infrastructure + Mongo**
- [x] `ioredis` 6.1.0, `bullmq` 6.7.9 (pinned), `lib/infra/` (config, redis, cache, queues, live-load, presence)
- [x] `src/worker/` (main, registry, guard) + esbuild step in the Dockerfile
- [x] Compose: `redis-cache`, `redis-queue`, `worker`, memory limits, CPU priority
- [x] `/api/health` (+ `?detail=1&ping=1`)
- [x] Tested on the built image (2026-12-09):
  - Redis config and auth;
  - the ping round trip;
  - the guard holding and releasing on a real test;
  - the API with Redis stopped, then automatic reconnect.
- [ ] Bull Board (deferred: `/api/health?detail=1` covers queue counts and workers for now)
- [x] Retuned for the shared KVM 4; `mongo` + `ollama` compose services (profiles), Ollama capped (2026-12-11)
- [ ] Deployed to the VPS (§9)
- [ ] Moved to the KVM 4 (§9.1)
- [ ] Mongo on the Docker network only (no public port), password rotated, backup taken (all part of §9.1)
- [x] Replica set decision: no, stays standalone (§5, 2026-12-11)

**Phase 2: live test path**
- [ ] 2a test content cache
- [x] 2b session cache + `forgetSession` at every writer (2026-12-12, `requireMember`, exam routes only)
- [x] Student requests read only their own roster row; Tests tab without students² work (2026-12-12, 5d)
- [x] 2c `accessOf` once per request (status, heartbeat, answers; 2026-12-11)
- [x] 2d heartbeat fast path (option A) + race tests (2026-12-11, `EXAM_FASTPATH`)
- [x] 2e app: heartbeat **10 s** (2 s retry after a failure), status poll skip; backend "seen" window 25 s (2026-12-12; ships with the next app release, after the backend)
- [ ] 2f test list / overview without question text
- [x] 2g per-attempt locking: `EXAM_LOCKING_DESIGN.md`, built 2026-12-12 behind `EXAM_STUDENT_LOCKS`
- [ ] 2h monitor snapshot cache
- [ ] Simulator at 500 / 1,000: no 503s

**Phases 3–9**
- [ ] Phase 3: web replicas via the host nginx `upstream` (only on 2+ cores)
- [x] Phase 4: remind / deadline / close / sweep jobs + XP queue, 2026-12-11. Not yet deployed. `warm` waits for 2a (nothing to warm until the test content cache exists).
- [x] Phase 5: mail + push queues (+ app `emailStatus` handling), 2026-12-11. Not yet deployed; the app change ships with the next release.
- [ ] Phase 6: read caches
- [ ] Phase 7: AI pre-generation + queue (+ app polling)
- [ ] Phase 8: PDF queue + pdf-worker (+ app `queued` stage)
- [ ] Phase 9: rate limits + monitoring

## 8. Session log

| Date | What happened |
|---|---|
| 2026-12-09 | Analysed `papers/` and `pcmb-paper/`, wrote this plan. The user confirmed: app + Mongo on one VPS (Docker), Mongo standalone, Ollama on a separate KVM 4, target 500–1,000 students, heartbeat to be slower (5 s). |
| 2026-12-09 | The app VPS is a KVM 1 (1 vCPU, 4 GB). The TLS front is nginx 1.24 on the host (seen in the response headers). Added §1.6, recommending an upgrade before a 500+ student test. Phase 0 emulates 1 core; Phase 3 uses the host nginx and needs 2+ cores. |
| 2026-12-09 | **Step 1 built and tested** on branch `feature/redis-bullmq`, not committed. Checks:<br>- tsc and lint clean; 23 new tests pass;<br>- full suite 772/775. The 3 failures were there before this branch: the joining-code tests expect `XXXX-XXXX`, the code makes `XXXXXXXX`; not touched here.<br>- End to end on the built image with a throwaway MongoDB, as listed in the §7 Phase 1 checklist.<br><br>Idle memory: worker ~40 MB, redis-cache ~19 MB, redis-queue ~6 MB.<br><br>Lessons:<br>- a BullMQ Queue made before its connection is ready fails for good, so Queues are made only on a ready connection;<br>- `MONGODB_DB` in compose overrides the database named in `MONGODB_URI`. |
| 2026-12-11 | The user is moving the API and Mongo onto the KVM 4 that runs Ollama. **Step 1b:** retuned every default for that shared box (§0 decisions), added the `mongo` / `ollama` compose services behind profiles, Ollama's CPU cap + `AI_LEARNING_OLLAMA_THREADS`, and allowed `http://ollama:11434`. **Step 2 built:** mail + push queues, sealed job data, a Gmail rate limit, push resume + receipts, the "no live worker → inline" safeguard, and the app's `emailStatus`.<br><br>Checks:<br>- tsc and lint clean in both projects (the one lint error left, `scripts/generate_api_guide_pdf.ts`, was there before);<br>- full suite with real Redis 785/788, the same 3 joining-code failures as before; AI tests 105/105;<br>- `docker compose config` valid with and without the profiles;<br>- `npm run build:worker` OK.<br><br>Also fixed: ESLint now ignores `dist/` (the worker bundle had added 592 errors). Lessons:<br>- BullMQ custom job ids can't contain `:`;<br>- jobs **without** a priority run before prioritized ones, so OTP codes have none;<br>- the worker registry now loads models, so tests that import it need a `MONGODB_URI` (nothing connects). |
| 2026-12-11 | **Step 3 built:** the XP queue and the scheduled test jobs (close, deadline, remind, sweep every 10 min) in `lib/test-jobs.ts`, hooked into test create / edit / end / delete, attempt start and attempt control. The jobs call the same locked functions as the requests, with fixed job ids, so a job and a request racing do the work once. Reminders and "results are out" pushes are behind `TEST_REMINDERS` / `TEST_RESULTS_PUSH` (off).<br><br>Checks:<br>- full suite with real Redis 794/797, without Redis 770/773 (the same 3 joining-code failures); AI tests 105/105; tsc clean; lint: only the old `generate_api_guide_pdf.ts` error; `npm run build:worker` OK.<br><br>Lesson: the first full run sat for over an hour because Docker Desktop restarted mid-run and took the test Redis with it; BullMQ workers retry forever, so the 3 Redis test files never exited. Run the suites with `--test-timeout=120000 --test-force-exit` and log to a file (not through `grep`, which shows nothing until the end). Each full run takes ~2 min. |
| 2026-12-11 | **Step 4 built and run:** `QUEST_PERF=1` Server-Timing (handler ms, DB operations, lock waits) in `route()`, the load simulator and a load stack (production image + throwaway MongoDB pinned to 4 cores, optional replica set). Baseline in §5: today's exam path fails at ~30–50 students in one test, because of the room lock (polling through a 10-connection pool), with the web process at one core and the rest idle. A replica set is worse, so MongoDB stays standalone. Not measured yet: PDF and explanation times (need the real bank / the KVM 4). |
| 2026-12-11 | **Step 5a built and measured** (pushed Steps 3–4 first): heartbeat fast path behind `EXAM_FASTPATH`, lock only when due on reads, per-process lease queue, room without questions on status/heartbeat/answers, 2c. 100 students: 0 errors (was 2,159). 300+ still fails on the room lock; 3 web processes (`scripts/load/compose.replicas.yml`) don't help, so 2g is next and needs a design note first. New: `tests/exam-fastpath.test.ts` (12 race tests on standalone MongoDB), the simulator's `--app-2e`. Full suite green apart from the 3 old joining-code failures. |
| 2026-12-12 | Wrote `EXAM_LOCKING_DESIGN.md` (two-level lock); the user approved it. **Step 5b built:** `withStudentLock` + ExamHold, the teacher's drain, questions cache, behind `EXAM_STUDENT_LOCKS`. 9 race tests (G1–G8), full suite green on and off. Simulator: 300 students error-free (1 web process); 1,000 with 3 web processes all start, 0 "busy" (was 5,583); the 4 cores are now full on CPU. Load stack: nginx needed `worker_connections` above 1,024 for 1,000 phones (so will the VPS nginx). |
| 2026-12-12 | Pushed 5a–5b. **Step 5c:** one attempt lookup per request, no live completion check on exam polls, Tests tab without question text (2f). 1,000 students / 3 web processes: 812 submitted (was 626). What's left is capacity (~100 requests/s on 4 cores vs ~750/s offered): a decision for the user. |
| 2026-12-12 | Explained the capacity options. **The user chose option 1 (cut CPU per request) as Step 5d, to start next session**: profile, 2b session cache, lighter documents (plan in the RESUME HERE block). Then option 2 (2e + longer heartbeat) and option 3 (measure on the KVM 4). 5c not pushed yet. |
| 2026-12-12 | **Step 5d built, measured, committed (`59dd37b`, not pushed).** Profile: no hotspot (as 5a). Built the 2b session cache (`requireMember`, `forgetSession` at every writer). Then found that the simulator never seeded a roster, while every real test has one: with it, 1,000 students crash every web process (heap) and the Tests tab did students² work. Fixed: own roster row on every student path, start/submit without the whole room, Tests tab with sets and without class-wide counts for students. Results in §5 "Step 5d": real roster at 1,000 / 3 web: crash → 900 submitted; legacy 812 → 954.<br><br>Checks: tsc and lint clean; full suite 831/834 in both lock modes (the 3 old joining-code failures; one run also had a network timeout in `step1-security` from Cloudinary and a flaky enrollment race test, which passed 5/5 alone); 12 new session-cache tests (real Redis + Redis down) and new own-row/Tests-tab tests.<br><br>Lessons: compare builds back to back (an early run made 5d look worse than 5c purely from machine state); give each 1,000-student run a fresh stack. |
| 2026-12-12 | Pushed 5c + 5d to `origin/feature/redis-bullmq`. Explained the KVM 4 move and the heartbeat. **The user chose a 10 s heartbeat; built it (Step 5e):** app `706eae8` (10 s, 2 s retry after a failure, status poll only when unheard; new test in `tests/exam-visibility.test.mjs`), backend `273492a` (25 s "seen" window + test; simulator). 1,000/1,000 submitted twice. Checks: server suite 831/834 (the 3 old failures; the flaky enrollment race once more); app tests 728/729 (`create-test-flow` "two full-screen routes share one draft" fails without this change too); tsc clean; lint clean on the touched files (the app has old lint errors elsewhere). Pushed both repos to `origin/feature/redis-bullmq` (papers `273492a`, pcmb-paper `706eae8`). |

## 9. Deploying (each step)

The same flow as today: build and push on the dev machine, pull on the VPS. **Restarting `web` takes the API away for a few seconds, so do it only when no test is live.** Check first with `/api/health?detail=1`: `live.studentsInProgress` and `studentsStartingSoon` should be 0.

**First time (Step 1):**
1. Commit the branch and build the image as usual:
   - `docker compose build web`
   - `docker push exponentor/quest:latest`
2. On the VPS, next to `.env`:
   - copy the new `docker-compose.yml`;
   - add `REDIS_PASSWORD=<openssl rand -hex 24>` to `.env`, letters and digits only.
   - Compose refuses to start without it, and stops nothing in that case.
   - **Still on the KVM 1?** The defaults are now for the KVM 4, so also copy the KVM 1 column from `infra.env.example` into `.env`: the container sizes, the worker concurrencies, `HEAVY_QUEUES=pdf` and `LIVE_TEST_PAUSE_AT=20`. Leave `COMPOSE_PROFILES` empty.
3. Check that no test is live, then run on the VPS: `docker compose pull && docker compose up -d`
   - This creates `redis-cache`, `redis-queue` and `worker`, and recreates `web`.
4. Check it works:
   - `curl -H "X-Admin-Key: <ADMIN_API_KEY>" "http://127.0.0.1:3010/api/health?detail=1&ping=1"`
   - Expect: both Redis `ok`, one worker listed, `roundTrip.state: "completed"`.
5. Watch memory for a day with `docker stats`. Step 1 adds about 70 MB at idle.

**If something goes wrong:**
- `QUEUES_DISABLED=true` and/or `CACHE_DISABLED=true` in `.env`, then `docker compose up -d web worker`. The app behaves exactly as before Redis.
- Or redeploy the previous image.
- `worker`, `redis-cache` and `redis-queue` can be stopped or restarted at any time, even during a test: jobs wait, and the API carries on without Redis.

**Later steps:** build, push, pull and `docker compose up -d`, again outside live tests. A step that only changes the worker can be deployed any time with `docker compose up -d worker`.

**Mongo hardening (Phase 1, VPS work, not code):**
- MongoDB on the Docker network only, with no public port;
- password rotated;
- `mongodump` backup;
- then the replica-set decision after the simulator (Step 4).

### 9.1 Moving to the shared KVM 4 (API + MongoDB + Ollama)

This also does the Mongo hardening above: Mongo gets no public port and a new password, and the dump is the backup. Pick a quiet hour with **no test live or scheduled**. The API is down from step 5 to step 7, about 10–20 minutes, mostly the dump and restore.

**Before the day**
1. On the KVM 4:
   - install Docker + the compose plugin, nginx and certbot;
   - add a 4 GB swapfile;
   - make sure `ufw` allows only 22, 80 and 443 (plus Tailscale).
2. Lower the DNS TTL of `quest.exponentor.com` to 300 s a day ahead.
3. Ollama, choose one:
   - **In compose (recommended):** the limits then live in `docker-compose.yml`. Stop the host's Ollama (`sudo systemctl disable --now ollama`) to free port 11434 and its RAM. After step 4, `docker compose exec ollama ollama pull qwen3.5:4b-q4_K_M`, then pin `OLLAMA_IMAGE` to the version you test with.
   - **Keep the host install:** leave `ollama` out of `COMPOSE_PROFILES`. Add the same limits with `sudo systemctl edit ollama`:
     ```
     [Service]
     CPUQuota=300%
     CPUWeight=10
     MemoryMax=6G
     Environment=OLLAMA_NUM_PARALLEL=1 OLLAMA_MAX_LOADED_MODELS=1
     ```
     Then keep `AI_LEARNING_OLLAMA_URL=http://<this box's Tailscale IP>:11434`.

**.env on the KVM 4** (copy the KVM 1's `.env`, then change):
```
COMPOSE_PROFILES=mongo,ollama
MONGO_ROOT_USER=<new>
MONGO_ROOT_PASSWORD=<new, letters and digits>   # the rotation
MONGO_VERSION=<mongod --version on the KVM 1, e.g. 7.0>
MONGODB_URI=mongodb://<user>:<password>@mongo:27017/pcmb?authSource=admin
AI_LEARNING_OLLAMA_URL=http://ollama:11434
AI_LEARNING_OLLAMA_THREADS=3
REDIS_PASSWORD=<openssl rand -hex 24>
```
Remove any KVM 1 overrides (concurrency, sizes); the defaults are for this box.

**On the day**
4. KVM 4: `docker compose pull && docker compose up -d mongo ollama`, and load the model (step 3).
5. KVM 1: check `/api/health?detail=1` shows no students in a test. Then `docker compose stop web` so nothing writes during the copy, and take the dump:
   `mongodump --uri "<old URI>" --archive=/tmp/pcmb.gz --gzip`
6. Copy it over (`scp`, Tailscale), then restore it on the KVM 4:
   `docker compose exec -T mongo mongorestore -u <user> -p <password> --authenticationDatabase admin --archive --gzip < pcmb.gz`
7. KVM 4: `docker compose up -d`. Check:
   - `curl -H "X-Admin-Key: …" "http://127.0.0.1:3010/api/health?detail=1&ping=1"`: Mongo, both Redis and one worker OK.
   - One explanation from the app works.
8. Traffic:
   - copy the nginx site + certificate config, or `certbot --nginx -d quest.exponentor.com` after the DNS switch;
   - point the A record at the KVM 4;
   - until DNS has moved everywhere, point the KVM 1's nginx `proxy_pass` at `http://<KVM 4 Tailscale IP>:3010`, so phones still on the old address reach the new server.
9. Watch `docker stats` for a day. Ollama should stay under 6 GB, Mongo under 4 GB, and swap barely used.
10. Keep the KVM 1 (with its Mongo stopped, not deleted) for a week as the way back, then cancel it.
