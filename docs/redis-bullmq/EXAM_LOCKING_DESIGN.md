# Exam locking: design note for Step 5b (plan item 2g)

Status: **approved and built 2026-12-12** (`papers` commit `e83c02a`, behind `EXAM_STUDENT_LOCKS`, off by default). Results in §9.
Written 2026-12-12. Part of the Redis + BullMQ plan, `PLAN.md` next to this file (Phase 2, item 2g). The numbers are in §5 of the plan.

---

## 1. In one paragraph

Today every change to a student's attempt takes **one lock for the whole test**, so 1,000 students queue behind each other: one student's answer save waits for another student's start. The lock gets through about 7–10 operations a second, and above ~300 students most requests time out as "This test is busy". The proposal is a **two-level lock**. A student's own actions (start, save, submit, away report, being scored when time is up) lock **only that student**, so different students run side by side. Teacher actions (End Test, extend, resume, finalize, releasing results, editing or cancelling a test) still lock **the whole test**. While a teacher action runs, no student action runs. Every exam rule that holds today still holds; only students stop waiting for each other.

---

## 2. What happens today

### 2.1 The lock

`withTestLock(test, run)` in `papers/src/lib/test-lock.ts`. Production MongoDB is standalone (no transactions), so the lock is a **lease** on the test document:

1. Set `lockedUntil` (now + 30 s) and `lockToken` on the TestRoom, only if no one holds it. Waiters retry every 25–75 ms, for up to 10 s, then answer **503 "This test is busy"**.
2. Load the whole test again (`claim()`): every question and solution, ~128 KB for 60 questions.
3. Run the operation.
4. Clear the lease.

Since Step 5a, requests in the same web process wait in an in-memory queue, so only one of them polls MongoDB at a time.

### 2.2 Who takes it (12 call sites)

| Operation | Who | File | Takes the test lock for |
|---|---|---|---|
| Start | student | `attempts.ts` `startAttempt` | not after close / End Test / release; roster claim; one attempt |
| Save answers | student | `attempts.ts` `saveAnswers` | no save after the attempt ends; version checks |
| Submit | student | `attempts.ts` `submitAnswers` | final save + score as one step |
| Scored when time is up | student's own requests, the deadline job | `attempts.ts` `finalize` | score once, never after an extension moved the deadline |
| Away report (old app) | student | `attempts.ts` `recordEvent` | pause for leaving the app |
| Heartbeat with news (left the app, came back, new device) | student | `attempt-visibility.ts` `reportVisibility` | pause after the 10 s grace |
| Upgrade to versioned answers | student | `attempts.ts` `startAttempt` | one-field change |
| Extend / resume / finalize one student | teacher | `attempt-control.ts` `controlAttempt` | deadline and pause decisions |
| End Test | teacher | `attempt-control.ts` `endTest` | stop everyone, score every open attempt |
| Release results | anyone reading a closed test, the close job | `test-completion.ts` `completionReleased` | answer key only once no one can still write |
| Edit a scheduled test | teacher | `api/tests/[id]/route.ts` PATCH | not once opened or started |
| Cancel a scheduled test | teacher | `api/tests/[id]/route.ts` DELETE | same |

Lock-free since Step 5a: plain heartbeats, status checks and reads with nothing due.

### 2.3 Why it breaks at scale

- **One queue for everyone:** student A's save waits for student B's start, though they never touch the same data.
- **Slow per turn:** each turn makes ~6 database calls one after another and loads the 128 KB test, so a turn takes 100+ ms on a busy server. That gives ~7–10 turns a second.
- **The rush:** 1,000 students pressing Start within 10 s need ~100 turns a second, and saves (one every ~20 s each) add ~50 a second.
- **More processes don't help:** between processes the lease is polled again (25–75 ms sleeps), so 3 web processes did worse than 1.

| 2 s heartbeat, 4 cores, after Step 5a | Submitted | "Busy" errors |
|---|---|---|
| 100 students | 100 / 100 | 0 |
| 300 students | 243 / 300 | 2,399 |
| 1,000 students | 504 / 1,000 | 3,468 + 1,122 timeouts |

---

## 3. What the lock must keep guaranteeing

These hold today and must hold after the change. Each one gets a race test.

| # | Guarantee |
|---|---|
| G1 | **No answer lands after the attempt ends.** Not after submit, End Test, the deadline or a pause. |
| G2 | **End Test is final.** Once it returns, every open attempt is scored with exactly the answers saved before it, and nothing changes them afterwards. |
| G3 | **An extension wins over an old expiry.** A scoring decided on the old deadline never lands after a teacher extended it. |
| G4 | **One student's actions happen in order.** Two saves, or a save and a submit, from the same student never interleave (versions, `rev`). |
| G5 | **Results are released only when no one can still write.** Never while an extended or paused student can still save. |
| G6 | **No start after close, End Test or release**, and none before opening. One attempt per student (also a unique index). |
| G7 | **A teacher decides on what they saw.** Resume and finalize apply only to the pause the teacher looked at. |
| G8 | **A crashed server never blocks a test forever.** Its lease expires. |

---

## 4. Proposal: a two-level lock

### 4.1 The idea

The usual readers-writers lock, applied to students and teachers:
- **Student actions take a "student hold"** on *their own* attempt. Holds of different students never wait for each other. Two actions of the same student wait for each other (G4).
- **Teacher actions take the test lock as today, and also wait until no student hold is active.** While they hold it, no new student action starts.

So a teacher action still runs **alone**, exactly as today (G2, G3, G5, G7 are untouched), and student actions run in parallel with each other.

### 4.2 How a student action runs (new `withStudentLock`)

1. **Take the hold.** Upsert one small document in a new collection `examholds`, `_id: "<testId>:<studentId>"`, `until: now + 15 s`, `token`. This only works if no one holds it or it has expired. Another request of the same student waits in that process's in-memory queue (as Step 5a does for the test).
2. **Check the test lock.** Read the TestRoom *without its questions* (a small read, not a 128 KB document). If a teacher holds the test lock: give the hold back, wait until the teacher is done (one waiter per process and test, not one per student), and start again.
3. **Run the operation** against that copy of the test, with the questions from a per-process cache (§4.5). Attempt writes keep their `rev` checks as today.
4. **Give the hold back** (delete the document).

About 4 database calls, none of them waiting on other students.

### 4.3 How a teacher action runs (`withTestLock`, changed)

1. **Take the test lease**, as today. From this moment new student actions see it in step 2 and wait.
2. **Drain:** wait until `examholds` has no unexpired hold for this test. Student actions already running finish, which takes milliseconds.
3. **Run the operation**, as today.
4. **Release the lease.**

### 4.4 Why it is safe

The student **writes the hold, then reads the test lock**. The teacher **writes the test lock, then reads the holds**. On one MongoDB server each write is visible to every read that comes after it. So of any student action and any teacher action, at least one sees the other:
- the student sees the teacher's lock and waits; or
- the teacher sees the student's hold and waits for it.

They never both run at once. This is the standard pattern for this kind of lock. It needs nothing MongoDB doesn't already guarantee on a standalone server.

Crashes (G8): a hold expires after 15 s and the test lease after 30 s, as today. Expired holds are ignored by the drain, and MongoDB deletes them on its own (a TTL index on `until`).

A stalled student action, still running after its hold expired (say, the database froze for 15 s), could overlap a teacher action. The attempt's `rev` check then refuses one of the two writes (409, "try again") rather than mixing them. Today's 30 s lease has the same edge, so this is no weaker than now.

### 4.5 Questions cache

Once a test has opened, its questions can't change: the edit route refuses. So each process can keep the questions of an open test in memory after loading them once. They are used for scoring, answer checks and `maxScore`. Tests not yet open are always read from MongoDB, and nothing is cached before opening. This removes the 128 KB load from every turn. Teacher actions keep loading the full test, as today.

### 4.6 Which operation takes which lock

| Operation | Today | After |
|---|---|---|
| Start, save, submit, scored at time up, away report, heartbeat with news, versioned-answers upgrade | test lock | **student hold** |
| Plain heartbeat, status, reads with nothing due | none (Step 5a) | none |
| Extend, resume, finalize one student, End Test, release results, edit, cancel | test lock | test lock + **drain student holds** |

### 4.7 Why not the alternatives

| Alternative | Why not |
|---|---|
| MongoDB replica set + transactions | Measured worse: requests hang until the phone gives up (§5 of the plan). |
| A lock in Redis | Redis would then decide exam correctness. The plan's rule is that Redis holds only copies and queues. Redis down would stop the exams or need a second lock path. |
| No locks, only `rev` checks on the attempt | G2 breaks. End Test would have to write every attempt *before* stopping saves, and a save between "the test is ended" and "this attempt is scored" would land. It also makes every multi-step action (check pause, then save) retry by hand. |
| A lock field on the attempt itself | A start has no attempt yet. A separate `examholds` document works the same for every action. |

---

## 5. What changes (the diff)

### 5.1 Behaviour

| | Today | After |
|---|---|---|
| Student A waits for student B | yes, for every start, save, submit | **never** |
| Same student's two actions | one at a time | one at a time (unchanged) |
| Teacher action vs students | runs alone | runs alone (unchanged); waits a few ms for students already inside |
| Students during a teacher action | wait (up to 10 s, then 503) | the same |
| Test document loaded per student action | whole, with questions (128 KB) | small, without questions; questions from the cache |
| Database calls per student action | ~6, in one global queue | ~4, side by side |
| Waiting on a busy test | in-process queue + one poller per process | the same, also for "teacher busy" |
| API, app, data in attempts | — | **no change** (old app builds unaffected) |

### 5.2 Code

| File | Change |
|---|---|
| `src/lib/test-lock.ts` | New `withStudentLock(test, studentId, run)`. `withTestLock` gains the drain step. A per-process waiter for "teacher holds this test". |
| `src/models/ExamHold.ts` (new) | `{ _id: "<testId>:<studentId>", testId, until, token }`, index on `testId`, TTL index on `until`. |
| `src/lib/test-content.ts` (new) | Questions cache for open tests (§4.5). |
| `src/lib/attempts.ts` | `startAttempt`, `saveAnswers`, `submitAnswers`, `finalize`, `recordEvent` use `withStudentLock`; questions come from the cache. |
| `src/lib/attempt-visibility.ts` | The locked heartbeat path uses `withStudentLock`. |
| `src/lib/attempt-control.ts`, `test-completion.ts`, `api/tests/[id]/route.ts` | No change: they keep `withTestLock`, which now drains. |
| Replica-set mode (transactions) | No change. The new path is for the standalone lease only, the production setup. |

### 5.3 Switch

`EXAM_STUDENT_LOCKS`: `true` uses the student hold, `false` uses the test lock for everything, exactly as today. It ships **off**. It is turned on after the race tests and the simulator pass, and can be turned off again without a new image.

---

## 6. Tests before it is turned on

New race tests on standalone MongoDB, each run many times:
1. **G1/G2:** End Test while 100 students save and submit. Afterwards every attempt is scored, no save succeeded after End Test started, and the scores match the saved answers.
2. **G3:** extend while that student's deadline job and saves run. The extension holds and nothing scores on the old deadline.
3. **G4:** one student's save, submit and away report at once: one order, correct versions.
4. **G5:** results released while an extended student saves: never released before their last save.
5. **G6:** starts racing End Test, and starts at the opening moment racing edit and cancel.
6. **G7:** resume while the same student's heartbeat pauses them again.
7. **G8:** a holder "crashes" (hold left behind): the teacher action proceeds after 15 s, students after their own hold expires.
8. Every existing exam test passes with the switch on and off (`phase2*`, `release-decisions*`, `exam-fastpath`, `test-jobs`).

Then the simulator at 300, 500 and 1,000 students, and with 3 web processes.

**Done when** 1,000 students start, write and submit with no "busy" errors on the KVM 4 setup, and an End Test during that load scores everyone.

## 7. Risks and open points

- **Teacher actions under full load:** End Test scores attempts one by one (1,000 → a few seconds) while students wait. That's the same as today. If too slow, it can be batched later.
- **Release decisions after closing:** while extended students are still writing, every reader of the closed test asks for the test lock (as today). With many readers this could queue. Watch it in the simulator; a short-lived cached "not yet" decision is the fix if needed.
- **Load moves to MongoDB:** ~4 calls per student action at ~150 actions/s is ~600 calls/s, well within MongoDB on the KVM 4. The simulator confirms this.
- **After this,** the web process's CPU is the limit again. That's when more web processes (Phase 3) and the app change 2e start to pay.

---

## 8. Decision needed

Approve the two-level lock as described: student hold + test lock with drain, behind `EXAM_STUDENT_LOCKS`, off by default. Then I build it, add the race tests in §6, measure, and report before it is turned on.

---

## 9. Result (2026-12-12)

Built as described; the code is where §5.2 says. One addition: before a test opens no student action needs the questions, so none are loaded then.

**Tests:** `tests/exam-student-locks.test.ts`, 9 tests on standalone MongoDB:
- the lock itself: students side by side, one student at a time, a teacher alone, and the switch off;
- G1/G2, G3, G4, G5, G6, G8 and the questions cache.

They passed 4 runs out of 4. The full suite passes with the switch on and off, apart from the 3 old joining-code failures. G7 (resume vs a pausing heartbeat) is covered by `exam-fastpath.test.ts`.

**Simulator** (4 cores, 2-minute runs):

| | Before (Step 5a) | Student locks |
|---|---|---|
| 300 students, 1 web process | 243 submitted, 2,399 "busy" | **300 / 300, no errors** |
| 500 students, 1 web process | 232 submitted, 3,303 "busy" | **485 / 500**, 0 "busy", 15 timeouts |
| 1,000 students, 3 web processes | 345 submitted, 5,583 "busy" | **all 1,000 started, 626 submitted, 0 "busy"** |
| 1,000, 3 web processes, app change 2e | 389 submitted | **all 1,000 started, 844 submitted** |

**What limits it now:** plain CPU. At 1,000 students the 4 cores are full: 3 web processes at ~85% each plus MongoDB at ~110%. Requests then take 15–25 s and some time out after 30 s. The lock is no longer in the picture (0 "busy", 0 lock waits).

**Next:**
- **2e (app):** a 5 s heartbeat, and no status poll while heartbeats answer. Measured: 626 → 844 submitted.
- **Fewer database calls per request:** a status check makes 6.
  - 2b, the session cache: the User and Tuition reads on every request.
  - The attempt is looked up twice (access check and current attempt).
  - A query for extended attempts runs on every request.
- **2f:** the Tests tab still loads up to 200 tests with all their question text.
- **On the VPS:** raise nginx `worker_connections`. 1,000 phones need more than the default 1,024, as the load stack showed.
