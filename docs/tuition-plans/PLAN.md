# Tuition registration, first login and plans: plan

Status: **built** (2027-01-01), not committed yet; both repos on `feature/integrate-syllabus`. What was built and where: [PROGRESS.md](PROGRESS.md). Payments (§8) are not built.

## 1. The scenario

1. A tuition contacts us and gives its details.
2. The super admin registers it in the admin console (papers `/admin`), choosing a plan (how long it may use the app).
3. The tuition's owner gets a welcome email: "you're registered", with Play Store / App Store links and how to log in.
4. First login: no password exists. The owner enters their email, gets a 6-digit code, and creates a password.
5. After that: email + password, as today.
6. The owner sees their plan ("Yearly plan · Valid till 31 Dec 2027").
7. When the plan ends, nobody in the tuition can use the app. The owner sees "Your plan has expired: renew". The data is kept.
8. Later (not now): a list of plans with prices, renewing with an in-app payment.

## 2. What already exists (reused, not rebuilt)

| Need | Already there |
|---|---|
| Register a tuition | `POST /api/admin/tuitions` + console form `admin/(console)/tuitions/page.tsx`. Today the admin **types a starting password** and sends it by hand. That is replaced. |
| Block a whole tuition | `Tuition.active`, checked in `checkLogin` and `checkedUser` (`lib/auth.ts`) and cached by `tuitionActive` (`lib/session-cache.ts`). Every request goes through these, so plan expiry hooks in here, once. |
| Emailed codes | `lib/email-codes.ts`: hashed, valid 10 min, 5 tries, 1 a minute and 5 an hour. `EmailCode` gets one new purpose. |
| Sending email without blocking | `lib/mail-jobs.ts` (the mail queue, falling back to sending inline) and `User.invitationStatus` (pending_send / sent / send_failed). |
| "Invited" accounts | `User.accountStatus: "invited" | "active"` (used today for admin-made students). |
| Error codes the app can branch on | `HttpError(status, message, code)`. |
| Daily jobs | `repeatCron(..., "Asia/Kolkata", ...)` in `src/worker/main.ts`. |
| Turning a tuition off by hand | The console's "Turn off tuition". It stays, as **Suspend** (separate from the plan). |

## 3. Names (what people see)

| Thing | Shown as |
|---|---|
| How long a tuition may use the app | **Plan** |
| Plan types | **Free trial** (14 days) · **Monthly** · **Quarterly** (3 months) · **Half-yearly** (6 months) · **Yearly** · **Custom** (pick an end date) |
| Dates | **Valid from** · **Valid till** (the last day the app works, inclusive) |
| Adding time | **Renew plan** (the owner's word) / **Extend plan** (the admin's word) |

Plan states (computed from the dates, never stored):

| State (API) | Label | When | Effect |
|---|---|---|---|
| `active` | Active | more than 7 days left | all normal |
| `ending_soon` | Ends soon | 7 days or less left | all normal; the owner sees a banner and gets reminders |
| `grace` | Expired: grace period | 1 to 3 days after Valid till | **still works for everyone**; the owner sees a red banner "Renew by 3 Apr to avoid interruption" |
| `expired` | Expired | after the grace period | teachers and students are blocked; the owner can only see the plan screen |
| `no_plan` | No end date | the tuition has no plan (the 3 existing Devane tuitions) | all normal, as today |
| `suspended` | Suspended | the admin turned the tuition off (`active: false`) | nobody can log in (today's behaviour) |

The grace period exists because a hard cut at midnight can catch a test in progress or a tuition whose payment is a day late. It is per tuition (`graceDays`, default 3; 0 = hard stop).

On screen:

- Owner, active: "**Yearly plan** · Active · Valid till **31 Dec 2027** · 364 days left"
- Owner, ends soon: "Your plan ends in 5 days (31 Mar 2027). Renew to keep using the app without a break."
- Owner, grace: "Your plan expired on 31 Mar 2027. Renew by 3 Apr to avoid interruption."
- Owner, expired: "**Your plan has expired.** Students and teachers of {Tuition} can't use the app until you renew. Your data is safe." Buttons: **Renew plan** (for now: call / WhatsApp / email us), **I've renewed, check again**, **Log out**.
- Teacher or student, expired: "**{Tuition}'s access is paused.** Your tuition's plan has expired. Please ask your tuition to renew it." Buttons: **Check again**, **Log out**. (They never see plan names or prices.)

## 4. Data

### 4.1 `Tuition`: new fields (all optional, so old documents need no migration)

```ts
plan?: {
  code: string;       // a preset's code from plansettings ("trial", "monthly", …) or "custom"
  label: string;      // the preset's name when chosen, kept so renaming a preset doesn't rewrite history
  startsAt: Date;     // start of the Valid from day, IST
  endsAt: Date;       // start of the day AFTER Valid till, IST (exclusive): one comparison, no "23:59:59"
  graceDays: number;  // filled from plansettings, changeable per tuition
  reminderDays: number[]; // days before Valid till, e.g. [7, 1]; from plansettings, changeable per tuition
  remindersSent: string[]; // e.g. "7d:2027-03-31", so a reminder goes once per end date
}

// Extra details taken at registration (the user asked what else helps the product)
city?: string; state?: string; pincode?: string;   // `address` stays as the street line
website?: string;
gstin?: string;            // optional; needed later for GST invoices
programs?: Program[];      // what they teach: JEE, NEET, boards… (from lib/school PROGRAMS)
expectedStudents?: "1-50" | "51-200" | "201-500" | "500+";
expectedTeachers?: "1-5" | "6-20" | "20+";
source?: "referral" | "visit" | "ads" | "social" | "other";  // how they found us
notes?: string;            // internal, admin console only
registeredAt?: Date;       // when we registered them (createdAt for old ones)
```

Why these: city and state for regional reports and, later, GST (the place of supply decides the tax). Programs decide which syllabus and question bank to emphasise. Expected students size the plan and, later, a seat limit. Source shows which sales channel works. Notes hold the sales conversation.

### 4.2 New collection `planchanges` (history, and the hook for payments later)

```ts
{
  tuitionId, kind: "started" | "extended" | "changed" | "ended_early",
  planCode, fromEndsAt: Date | null, toEndsAt: Date,
  by: { type: "admin" | "system" | "payment", label: string },
  note: string,
  payment?: { amount: number; currency: "INR"; method: "cash" | "upi" | "bank" | "online"; reference: string }, // recorded by hand now; by a payment webhook later
  createdAt
}
```

Every change to `Tuition.plan` goes through **one function**, `changePlan()` in `lib/plan.ts`, which writes the `planchanges` row, updates `Tuition.plan` and calls `forgetTuition`. When payments arrive, the webhook calls the same function with `by.type: "payment"`.

### 4.2b New collection `plansettings` (one document, edited on the console's Plan settings page)

```ts
{
  _id: "default",
  graceDays: 3, reminderDays: [7, 1],
  // The free trial's length is the "trial" preset's days; it's the default choice when registering.
  presets: [{ code: "trial", label: "Free trial", days: 14 }, { code: "monthly", label: "Monthly", months: 1 }, …],
  defaultPreset: "trial",
  updatedAt
}
```

Missing document = the built-in defaults above. Presets are what the forms offer; a tuition's plan keeps its own copy of the numbers, so editing a preset never changes a tuition's dates.

### 4.3 `User` (the owner account)

No new fields. A registered owner starts with `accountStatus: "invited"`, `emailVerified: false`, `invitationStatus: "pending_send"`, and a **random, unusable** `passwordHash` (the field is required; nobody knows the password, so no password login can work).

### 4.4 `EmailCode`

New purpose: `"activate-account"` (subject "Your code to set up your account").

## 5. Date rules (in `lib/plan.ts`, unit-tested)

- All days are India days (`Asia/Kolkata`).
- Months are **calendar months**, not 30 days. Valid till = start + N months − 1 day, with the day clamped to the month's length.
  - Monthly from 1 Jan → valid till 31 Jan. Monthly from 31 Jan → valid till 27 Feb: the next period starts 28 Feb (the month's last day), as billing systems do.
  - Yearly from 1 Jan 2027 → valid till 31 Dec 2027.
  - Free trial: start + 14 days − 1 day.
- **Extend** starts from the later of: the day after the current Valid till, or today.
  - Renewing early loses no days. Renewing after expiry starts from today, so the days spent expired aren't "paid for".
- **Custom**: the admin picks the Valid till date (must be today or later).
- **Change end date** (correcting a mistake, or a goodwill extension): any date. A note is required and recorded.
- **End now**: Valid till = yesterday, grace 0. A note is required.

## 6. Flows

### 6.1 Registering a tuition (admin console)

The console's "New tuition" becomes **Register tuition**, in four sections:

1. **Tuition**: name*, phone*, contact email, address, city*, state*, PIN, website, GSTIN.
2. **Owner (logs in to the app)**: full name*, login email*, mobile (WhatsApp)*.
3. **About**: programs taught, expected students, expected teachers, how they found us, internal notes.
4. **Plan**: plan type* (default Free trial), Valid from (default today), a live preview "Valid till 14 Jan 2027", grace days (default 3, under "More"). Optional **Payment received** (amount, method, reference).
   - **Send welcome email** checkbox, on by default.

The admin enters **no password**.

`POST /api/admin/tuitions` (new body; the old `{ password }` body still works so `scripts/create-tuition.mjs` doesn't break) does this:

1. Creates the Tuition and the owner User (invited). If the owner's email is taken, it removes the tuition again, as today.
2. Sets the plan through `changePlan()`, kind `started`.
3. Queues the welcome email (jobId `tuition-welcome-<userId>`) and returns `emailStatus`.

The success screen reads: "{Tuition} is registered. Welcome email sent to {email}. Plan: Free trial, valid till 14 Jan 2027." It also offers **Copy setup instructions**, for sending by WhatsApp.

### 6.2 The welcome email

- **Subject:** "{Tuition} is now registered on {App name}"
- **Body:**
  - Hi {Owner}, {Tuition} is registered. Your plan: **{Plan}**, valid till **{date}**.
  - **Get started in 3 steps:** 1. Download the app [Google Play] [App Store]. 2. Open it and tap **First time? Set up your account**. 3. Enter **{email}**, type the 6-digit code we email you, and create your password.
  - Then: add your teachers and students from the app.
  - Need help? {support phone / WhatsApp / email}. "You're getting this because {App name} registered {Tuition} at your request. If that's a mistake, reply to this email."
- The email carries **no password and no code**. The code is asked for at first login, so nothing usable sits in an inbox, and the email never goes stale.
- Store links come from environment settings (`PLAY_STORE_URL`, `APP_STORE_URL`). A missing one drops its button.
- Optional: a button `pcmb://setup?email=…` that opens the app at the setup screen (the `pcmb` scheme already exists). It falls back to the store links.
- The console shows the welcome status: **Sent / Not sent: Resend** (`POST /api/admin/tuitions/:id/welcome`), plus "Not set up yet" until the first login.

### 6.3 First login: set up the account (app)

1. The login screen gets a link: **First time? Set up your account**.
2. **Set up your account**: email → `POST /api/auth/setup/send { email }`.
   - It always answers "If this email was registered, a code is on its way", so nobody can use it to see who is registered.
   - It sends a code only to an `invited` tuition owner. An already-active account gets the normal "use Forgot password" path.
3. **Enter the code and create a password**: code, new password, confirm → `POST /api/auth/setup { email, code, newPassword }`.
   - The server checks the code, sets the password, `emailVerified: true`, `accountStatus: "active"`, `invitationStatus: "sent"`, raises tokenVersion and `lastLoginAt`.
   - It returns `{ token, user }`, **logged in at once**.
4. The owner lands on the tuition home with a one-time card: "Welcome! Your {plan} is valid till {date}. Start by adding your teachers."
5. If an invited owner types an email and some password on the normal login screen instead, the server answers `403 code: "setup_required"`, "This account isn't set up yet. Tap 'Set up your account' to get a code". The app jumps to step 2 with the email filled in.
   - This tells someone who types the email that it belongs to a registered tuition. That's acceptable, since tuition names are public anyway, and it saves confused owners. Noted as a choice.
6. **Forgot password** also works for an invited owner and ends the same way (it sets `accountStatus: "active"`), so there is no dead end.
7. Later logins: email + password, unchanged.

### 6.4 Enforcing the plan (server)

- `lib/plan.ts`: `planState(tuition, now) → { state, validTill, graceEndsOn, daysLeft }`.
- `tuitionActive` in the session cache becomes `tuitionAccess`. It caches `{ active, endsAt, graceDays }`, not a yes/no. The date is compared **at request time**, so expiry happens on the minute even with a cached value; the cache never needs clearing at midnight. The cache key changes name (`tuition-access:`), so old cached booleans are simply ignored.
- The three checks that read `active` (`checkLogin`, `checkedUser`, `requireAccount`'s loader) call `tuitionAccess`:
  - `suspended` → as today (401/403 "This tuition's account is turned off").
  - `expired`, for a teacher or student → `403 code: "plan_expired"`, "{Tuition}'s plan has expired. Please ask your tuition to renew it." Login is refused, and so is every request.
  - `expired`, for the owner → login **works**, and `/api/auth/me` works and includes the plan. `requireMember` answers `403 plan_expired` on every other route except the owner's **plan** route. The owner can see why and renew, but can't add students or run tests.
- **A test in progress:** not built as a special case. Access ends at midnight India time after the grace days, so an exam would have to be running at midnight on the last grace day. If that ever matters, allow saving and submitting an attempt started before the cutoff in the exam routes.
- The web tuition console and the student web exam use the same checks, so they are covered. Each gets a plain "plan expired" page.
- Old app builds get a 403 with a readable message, and behave as with a turned-off tuition today (log out with the message).

### 6.5 Showing the plan (app)

- `publicUser` (login and `/me`) adds, **for the owner only**: `plan: { code, label, state, validFrom, validTill, daysLeft, graceEndsOn }`. Teachers and students get only `planState` when it is `expired`.
- Owner **Profile → Plan** card: plan, state chip, Valid from / Valid till, days left, **Renew plan**. For now Renew opens a sheet: "To renew, contact us: call, WhatsApp, email", with the tuition's name and current plan filled into the message.
- Owner **home banner** in `ending_soon` (amber) and `grace` (red), with Renew.
- `auth-context`: a `plan_expired` answer **doesn't log out**. It sets status `plan_expired` and `_layout` shows `PlanExpiredScreen` (owner or member version, section 3). **Check again** calls `/me`, so the app opens on its own once the admin extends the plan.

### 6.6 Reminders (worker, daily 09:00 IST)

A `tuitions` job, `plan-reminders`, on `repeatCron`, finds tuitions whose Valid till is 7 days away, 1 day away, today, or whose grace ended yesterday, and sends the owner an email and a push:

- "Your plan ends in 7 days" / "Your plan ends tomorrow" / "Your plan expired today: renew within 3 days" / "Your access is paused".
- `plan.remindersSent` makes each one go out once per end date. An extension changes the end date, so the reminders start over correctly.
- Teachers and students get nothing (the owner is the customer).

### 6.7 Admin console

- **Tuitions list:** new columns **Plan** and **Valid till** and a state chip. Filters: All · Ends in 7 days · Grace · Expired · No end date · Not set up yet. The overview page counts each.
- **Tuition page → Plan panel:**
  - Current plan, state, dates.
  - **Extend plan**: a period, or a custom date, with a preview "new valid till", an optional payment received and a note.
  - **Change end date**: note required. **End plan now**: note required.
  - A **History** table from `planchanges`.
- **Tuition page → Owner panel:** login email, "Set up: yes / not yet", last login, **Resend welcome email**.
- The existing **Turn off tuition** is renamed **Suspend tuition**. It is independent of the plan: suspending doesn't change dates, and extending doesn't lift a suspension.

## 7. API summary

| Route | Who | What |
|---|---|---|
| `POST /api/admin/tuitions` | admin | register (new body); old `{ password }` body still accepted |
| `PATCH /api/admin/tuitions/:id` | admin | + city, state, pincode, website, gstin, programs, expected*, source, notes |
| `POST /api/admin/tuitions/:id/plan` | admin | `{ action: "extend" \| "set_end" \| "end_now", planCode?, validTill?, graceDays?, note, payment? }` |
| `GET /api/admin/tuitions/:id/plan` | admin | the plan + history |
| `POST /api/admin/tuitions/:id/welcome` | admin | resend the welcome email |
| `POST /api/auth/setup/send` | anyone | email a setup code (same answer either way) |
| `POST /api/auth/setup` | anyone | code + new password → logged in |
| `GET /api/tuition/plan` | owner | the plan (works while expired) |

## 8. Later: payments (kept in mind now, not built)

- The plan list moves from constants (`PLAN_CATALOG` in `lib/plan.ts`: code, label, length, `price: null`) to a `plans` collection with prices in INR and GST.
- **Renew plan** in the app opens checkout (Razorpay suits India: UPI and cards). Its webhook calls `changePlan(kind: "extended", by: payment, payment: {...})`. Nothing else changes, because every path already goes through `changePlan`.
- Invoices from `planchanges` plus the tuition's GSTIN, state and address (already captured).
- Possible seat limits per plan (students allowed), with `expectedStudents` as the starting point.
- Self-serve sign-up (a tuition registers itself on a trial) can reuse the same setup flow.

## 9. Build order (one step at a time, each with tests, on `feature/integrate-syllabus`)

1. **Plan core (papers):** the fields, `planchanges`, `lib/plan.ts` (date maths + states + `changePlan`), `tuitionAccess` in the session cache and the three checks, `plan_expired` / the test-in-progress allowance. Tests on mongodb-memory-server, never the production DB.
2. **Registration + welcome email + setup login (papers):** the new register body, the email template, `/api/auth/setup*`, `setup_required` on login, forgot-password ending `invited`.
3. **Admin console:** register form, list columns and filters, Plan and Owner panels, history.
4. **App (pcmb-paper):** Set-up-your-account screens, `PlanExpiredScreen` + auth-context, Plan card + banners, the updated screen test stubs.
5. **Reminders:** the daily worker job, emails + push.
6. `docs/database/SCHEMA_HISTORY.md` entry + `SCHEMA_CURRENT.md`. No data migration: tuitions without a plan read as "No end date".

## 10. Decisions (user, 2027-01-01)

1. **Nothing fixed in code: settings come from the server's environment.** Nothing is hard-coded, and the app reads these from the API, so a change needs no app release:
   - `APP_NAME` (default `Quest`).
   - `PLAY_STORE_URL`, `APP_STORE_URL`. Without them the email says "Download **Quest** from the Google Play Store or the Apple App Store" with no buttons. With them it shows the buttons.
   - `SUPPORT_EMAIL` (falls back to `SMTP_USER`), `SUPPORT_PHONE`, `SUPPORT_WHATSAPP`. Each one shows only when set.
   - All of these are listed in `infra.env.example`.
2. App name: **Quest** (the `APP_NAME` default).
3. Support contact: from the environment, as in point 1.
4. **Defaults the admin can change, not fixed.** A `plansettings` document in MongoDB (one row) holds them. It is edited on an admin console page, **Plan settings**, and starts with:
   - free trial 14 days, grace 3 days, reminders 7 and 1 days before the end;
   - the plan presets: Free trial (14 days), Monthly (1 month), Quarterly (3 months), Half-yearly (6 months), Yearly (12 months).
   - The admin can change these numbers, rename presets, and add or remove them.
   - When registering or extending, the form is **filled with the defaults, and each field can be changed for that tuition**: any number of days or months, or an exact Valid till date, plus its own grace days and reminder days. Those are stored on the tuition (`plan.graceDays`, `plan.reminderDays`).
5. An expired owner **can still log in** and sees only the plan screen (as recommended).
