# Tuition plans: progress (handoff)

Plan: [PLAN.md](PLAN.md). **All steps done; on GitHub `main` since 2027-01-02** (papers `9380fdc`, pcmb-paper `bfbbc0f`). New settings are listed in `.env.example` (local) and `infra.env.example` (server).

## papers (API, admin console, worker)

**Plan core**
- Pure date rules and states: `src/lib/plan-state.ts`.
- `src/lib/plan.ts`:
  - settings: `planSettings`, `readPlanSettings`, `savePlanSettings`
  - `changePlan`, the only writer of `Tuition.plan`; `readPlanChange`; `planHistory`
- Models: `Tuition.plan` plus profile fields, `PlanChange` (planchanges), `PlanSettings` (plansettings).
- Checks: `src/lib/auth.ts` `checkTuition`, with the `PLAN_EXPIRED` and `SETUP_REQUIRED` codes.
  - An expired owner still passes `requireAccount`: /me, the plan, push, the deletion request.
  - `requireUser` and `requireMember` refuse them.
- The session cache keeps `tuition-access:` objects, with the cutoff compared at request time.

**Registration + first login**
- `src/lib/tuition-register.ts`; the welcome and reminder emails in `src/lib/tuition-emails.ts`.
- `src/lib/app-info.ts` reads APP_NAME, the store URLs and SUPPORT_* from env.
- `POST /api/auth/setup/send` and `POST /api/auth/setup` (which logs in).
- Forgot password, and the admin "set a password", also finish setup.

**Admin API**
- `/api/admin/tuitions`: the list with plan and filters; registration (the old `{ password }` body still works).
- `/api/admin/tuitions/:id` (details), `/:id/plan`, `/:id/welcome`.
- `/api/admin/plan-settings`.
- Owner: `GET /api/tuition/plan`.

**Admin console**
- `src/app/admin/plans.tsx`, the shared pieces.
- The Register dialog and the list with filters: `tuitions/page.tsx`.
- `tuitions/[id]/plan-panel.tsx`: Extend, Change end date, End now, History.
- The Settings tab: owner set-up status, Resend welcome, Suspend.
- `plans/page.tsx`: Plan settings.

**Reminders**
- `src/lib/plan-reminders.ts`, the `system` queue job `planReminders`.
- Scheduled in `src/worker/main.ts`: 09:00 IST, `PLAN_REMINDERS_CRON`; `PLAN_REMINDERS=false` turns it off.

**Env**
- `infra.env.example` and the docker-compose `x-app-env` list: APP_NAME, PLAY_STORE_URL, APP_STORE_URL, SUPPORT_EMAIL, SUPPORT_PHONE, SUPPORT_WHATSAPP, PLAN_REMINDERS, PLAN_REMINDERS_CRON.
- MAIL_FROM_NAME now defaults to APP_NAME, not "PCMB Paper".

**Docs**
- `docs/database/SCHEMA_HISTORY.md` entry (no migration).

**Tests**
- `tests/tuition-plans.test.ts`, `tests/tuition-registration.test.ts`.

## pcmb-paper (app)

- `src/services/api-client.ts`: `ApiError.code`, `setOnPlanExpired`.
- `src/services/plan-api.ts`.
- `src/context/auth-context.tsx`:
  - status `planExpired`, which keeps the login
  - `setUpAccount`
  - `user.plan`
- `src/screens/setup-account-screen.tsx`, and the login screen's link plus its `setup_required` jump.
- `src/features/plan/`:
  - `plan-expired-screen.tsx` (owner and member)
  - `plan-card.tsx`, with the Profile card and the Home banner
  - `renew-options.tsx`
  - `plan-text.ts`
- `_layout.tsx` gating.
- Tests: `tests/tuition-plan.test.mjs`; `tests/ai-learning-providers.test.mjs` has new stubs and a gating test.

## Checked

- The admin console in Chrome against `npm run dev:local`.
- The app's web build against the same server: banner, Plan card, renew options, owner expired, member paused, renewed, setup redirect.
- The Android emulator run failed: after a cold boot the emulator froze, and Expo Go showed "EventEmitter of undefined" before the app's code ran. This wasn't isolated to these changes; the emulator stopped responding first.

## Known, not from this work

- papers: `tests/student-joining-code.test.ts`, 3 failures (join-code dash), already on origin/main.
- pcmb-paper: "two full-screen routes share one draft" (`create-test-flow`), already failing.

## Later

- Payments (PLAN.md §8): `changePlan(..., { by: { type: "payment" }, payment })` is the hook.
- The admin console's brand still says "PCMB Admin".
