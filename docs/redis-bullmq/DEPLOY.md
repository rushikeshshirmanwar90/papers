# Deploying the backend with Redis + BullMQ

For whoever deploys `papers` (the API) to the VPS. The full plan, measurements and
history are in [PLAN.md](PLAN.md) (start at "RESUME HERE"); the exam locking design is in
[EXAM_LOCKING_DESIGN.md](EXAM_LOCKING_DESIGN.md). Every server setting is listed in
[`infra.env.example`](../../infra.env.example) at the repo root.

**Never put a real password, URI or key in the repo** (this repo is public). They live
only in the server's `.env`. `papers/.env.local` on a dev PC points at the production
database: test with a throwaway MongoDB, never with it.

## What runs where

Everything is in `docker-compose.yml`, one image (`exponentor/quest:latest`) for the API
and the worker:

| Container | What it is |
|---|---|
| `web` | the API (Next.js) on host port 3010, behind the host's nginx (`quest.exponentor.com`) |
| `worker` | BullMQ worker: mail, push, XP, test close/deadline jobs. Same image, `node dist/worker.js` |
| `redis-cache` | Redis for short-lived copies (login checks); evicts when full, no disk |
| `redis-queue` | Redis for BullMQ jobs; never evicts, saved to disk (AOF) |
| MongoDB, Ollama | not in `docker-compose.yml`: MongoDB is deployed separately (`MONGODB_URI`) and Ollama runs on its own machine (`AI_LEARNING_OLLAMA_URL`, a private address; never `127.0.0.1` in `.env`, `deploy.sh` refuses it) |

Redis has a password and no host port. BullMQ is an npm library inside the image, not a
server. Code: `src/lib/infra/` (connections, cache, queues, settings), `src/worker/`.

If Redis or the worker is down, the API still works: the cache reads MongoDB, jobs run
inside the request as before Redis.

## Rules

- **Never restart `web` while a test is live.** Check first:
  `curl -H "X-Admin-Key: <ADMIN_API_KEY>" "http://127.0.0.1:3010/api/health?detail=1"`:
  `live.studentsInProgress` and `studentsStartingSoon` must be 0.
- `worker`, `redis-cache`, `redis-queue` may be restarted any time, even during a test.
- **Release order:** deploy the backend first, then release the app (`pcmb-paper`, same
  branch name). The app's 10 s heartbeat needs the backend's 25 s "seen" window.

## 1. Build and push the image (dev PC)

From `papers/` on branch `feature/redis-bullmq` (it contains everything on `main`):

```sh
docker compose build web
docker push exponentor/quest:latest
```

Before the first deploy, on the server, keep the current image as the way back:
`docker tag exponentor/quest:latest exponentor/quest:before-redis`.

## 2. Server `.env` (next to `docker-compose.yml`)

Copy the new `docker-compose.yml` from the branch to the server. Then add to `.env`:

```sh
REDIS_PASSWORD=<openssl rand -hex 24>   # letters and digits only; compose refuses to start without it
EXAM_STUDENT_LOCKS=true                 # per-student exam locks; needed for tests of 100+ students
```

The defaults in the code are for the **KVM 4** (4 vCPU, 16 GB, shared with MongoDB and
Ollama). **Still on the KVM 1** (1 vCPU, 4 GB)? Also copy the KVM 1 column of
`infra.env.example` into `.env` (container sizes, worker concurrency,
`HEAVY_QUEUES=pdf`, `LIVE_TEST_PAUSE_AT=20`) and leave `COMPOSE_PROFILES` empty.

For tests of ~500+ students, the host nginx needs `worker_connections 4096;` (the default
1,024 runs out).

## 3. Start and check

```sh
docker compose pull
docker compose up -d        # creates redis-cache, redis-queue, worker; recreates web
curl -H "X-Admin-Key: <ADMIN_API_KEY>" "http://127.0.0.1:3010/api/health?detail=1&ping=1"
```

Expect both Redis `ok`, one worker listed, `roundTrip.state: "completed"`. Then watch
`docker stats` for a day (Redis + worker add ~70 MB at idle).

## Explaining every topic ahead of time (optional)

The `explain-all` service (`src/worker/explain-all.ts`, profile `explain`) explains every
syllabus topic with the Ollama model and stores it in `ai_topic_explanations`, so a
student's "Explain" is served at once. It is not started by `docker compose up -d`:

```sh
docker compose --profile explain run --rm explain-all node dist/explain-all.js --status    # counts only
docker compose --profile explain run --rm explain-all node dist/explain-all.js --limit 3   # a trial
docker compose --profile explain up -d explain-all                                        # everything
docker compose logs -f explain-all                                                        # progress
```

One topic at a time, simpler → example → detailed; already-stored topics are skipped, so
stopping and starting again carries on. It waits while the model is down or a test is
live, and exits by itself when done. `EXPLAIN_ALL_MODES=simpler` in `.env` limits the modes.

## If something goes wrong

- `CACHE_DISABLED=true` and/or `QUEUES_DISABLED=true` in `.env`, then
  `docker compose up -d web worker`: the API behaves exactly as before Redis.
- Or run the previous image (`exponentor/quest:before-redis`).

## Moving to the KVM 4 (API + MongoDB + Ollama on one box)

> **Out of date:** `docker-compose.yml` no longer has `mongo` or `ollama` services (MongoDB is deployed
> separately, Ollama runs on its own machine), so `COMPOSE_PROFILES=mongo,ollama` and the `docker compose
> up -d mongo ollama` steps below do nothing. Keep `MONGODB_URI` and `AI_LEARNING_OLLAMA_URL` pointing at
> those two machines. The rest (load test, DNS, nginx) still applies.

The step-by-step runbook is PLAN.md §9.1. In short:

1. **Before the day:** Docker + compose, nginx, certbot, a 4 GB swapfile, `ufw` allowing
   only 22/80/443 (+ Tailscale). Lower the DNS TTL of `quest.exponentor.com` to 300 s.
   Run Ollama in compose (stop the host's: `sudo systemctl disable --now ollama`).
2. **`.env` on the KVM 4:** the KVM 1's `.env` plus `COMPOSE_PROFILES=mongo,ollama`, a
   **new** `MONGO_ROOT_USER` / `MONGO_ROOT_PASSWORD`, `MONGO_VERSION` (as on the old
   server), `MONGODB_URI=mongodb://<user>:<password>@mongo:27017/pcmb?authSource=admin`,
   `AI_LEARNING_OLLAMA_URL=http://ollama:11434`, `AI_LEARNING_OLLAMA_THREADS=3`,
   `REDIS_PASSWORD`, `EXAM_STUDENT_LOCKS=true`. Remove KVM 1 overrides.
3. **Load test on the KVM 4 before go-live** (no live traffic yet): copy this repo there,
   `LOAD_WEB_REPLICAS=3 LOAD_WEB_MEM=1g docker compose -f scripts/load/compose.yml -f scripts/load/compose.replicas.yml -f scripts/load/compose.redis.yml up -d --build --wait`,
   then `npx tsx scripts/load/exam-sim.mts --students 1000 --app-2e --stats quest-load-web-1,quest-load-web-2,quest-load-web-3,quest-load-mongo-1`
   (and `--students 500`), once with Ollama idle and once while it generates. It uses its
   own throwaway database. `down -v` after; a fresh stack per 1,000-student run.
4. **The day** (quiet hour, no test live or scheduled; API down ~10–20 min):
   `docker compose up -d mongo ollama` and pull the model
   (`docker compose exec ollama ollama pull qwen3.5:4b-q4_K_M`) → on the old server stop
   `web` and `mongodump` → `mongorestore` into the new `mongo` → `docker compose up -d` →
   health check → certbot + DNS to the KVM 4 (old nginx forwards meanwhile) → keep the
   old server a week as the way back.

## For Claude

When asked to deploy or to continue the Redis work: read this file, then PLAN.md's
"RESUME HERE" block and §9. Update PLAN.md's checklist and session log when something is
done. Do one step at a time, and never restart `web` during a live test.
