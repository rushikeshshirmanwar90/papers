// Creates the demo institute App Review (and Google Play review) logs in to:
// a tuition with its owner, a teacher and a student, a JEE batch the teacher
// teaches and the student is enrolled in, and a welcome announcement.
//
//   ADMIN_API_KEY=… node scripts/create-review-demo.mjs \
//     --server https://papers-jet.vercel.app \
//     --owner review.owner@yourdomain.com --teacher review.teacher@yourdomain.com \
//     --student review.student@yourdomain.com --password "Quest-Review-2026"
//
// Use email addresses you control: the student gets a welcome email. Running
// it again finds what already exists and only adds what's missing; it prints
// the three logins for the Notes field in App Store Connect.

function args() {
  const out = {};
  const list = process.argv.slice(2);
  for (let i = 0; i < list.length; i++) {
    if (!list[i].startsWith("--")) continue;
    const next = list[i + 1];
    out[list[i].slice(2)] = next === undefined || next.startsWith("--") ? true : list[++i];
  }
  return out;
}

const opts = args();
const key = process.env.ADMIN_API_KEY;
const server = String(opts.server ?? "http://localhost:3000").replace(/\/+$/, "");
const NAME = String(opts.name ?? "Quest Demo Institute");
const password = String(opts.password ?? "");
const emails = { owner: opts.owner, teacher: opts.teacher, student: opts.student };
if (!key) fail("Set ADMIN_API_KEY to the key the server has.");
if (Object.values(emails).some((e) => typeof e !== "string" || !e.includes("@"))) fail("Give --owner, --teacher and --student email addresses.");
if (password.length < 8) fail("Give a --password of at least 8 characters (used for all three logins).");

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Calls the API; `as` runs it as the demo tuition's owner (the admin console's bridge). */
async function call(path, { method = "GET", body, as, token } = {}) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  else headers["X-Admin-Key"] = key;
  if (as) headers["X-Admin-Tuition"] = as;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${server}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const error = new Error(`${method} ${path}: ${res.status} ${data?.error ?? ""}`);
    error.status = res.status;
    throw error;
  }
  return data;
}

const step = (text) => console.log(`- ${text}`);

// 1. The institute and its owner's login.
let { tuitions } = await call(`/api/admin/tuitions?q=${encodeURIComponent(NAME)}`);
let tuition = tuitions.find((t) => t.name === NAME);
if (tuition) {
  step(`${NAME} already exists`);
} else {
  const made = await call("/api/admin/tuitions", {
    method: "POST",
    body: { name: NAME, adminName: "Demo Owner", address: "Pune, Maharashtra", phone: "", loginEmail: emails.owner, password },
  });
  tuition = { id: made.tuition.id };
  step(`Created ${NAME} with owner ${emails.owner}`);
}
const tid = tuition.id;

// 2. A teacher of Physics, Chemistry and Mathematics.
let { teachers } = await call("/api/tuition/teachers", { as: tid });
let teacher = teachers.find((t) => t.email === emails.teacher.toLowerCase());
if (!teacher) {
  ({ teacher } = await call("/api/tuition/teachers", {
    method: "POST",
    as: tid,
    body: { name: "Demo Teacher", email: emails.teacher, phone: "", subjects: ["Physics", "Chemistry", "Mathematics"], password },
  }));
  step(`Added teacher ${emails.teacher}`);
} else step("Teacher already exists");

// 3. A JEE 11th batch the teacher teaches.
let { batches } = await call("/api/tuition/batches", { as: tid });
let batch = batches.find((b) => b.name === "JEE 11th Demo");
if (!batch) {
  ({ batch } = await call("/api/tuition/batches", {
    method: "POST",
    as: tid,
    body: {
      name: "JEE 11th Demo",
      program: "JEE",
      standard: "11th",
      venue: "Room 1",
      teachers: ["Physics", "Chemistry", "Mathematics"].map((subject) => ({ teacherId: teacher.id, subject })),
    },
  }));
  step("Created batch JEE 11th Demo");
} else step("Batch already exists");

// 4. A student enrolled in it, with the first-login password change done so
//    the reviewer lands straight in the app.
let { students } = await call(`/api/tuition/students?q=${encodeURIComponent(emails.student)}`, { as: tid });
if (!students.some((s) => s.email === emails.student.toLowerCase())) {
  const temporary = `${password}-first`;
  await call("/api/tuition/students", {
    method: "POST",
    as: tid,
    body: { name: "Demo Student", email: emails.student, password: temporary, program: "JEE", standard: "11th", batchId: batch.id, enrollmentMethod: "enroll_immediately" },
  });
  const { token } = await rawLogin(emails.student, temporary);
  await call("/api/auth/change-password", { method: "POST", token, body: { currentPassword: temporary, newPassword: password } });
  step(`Added student ${emails.student}, enrolled in JEE 11th Demo`);
} else step("Student already exists");

async function rawLogin(email, pass) {
  const res = await fetch(`${server}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: pass }) });
  const data = await res.json();
  if (!res.ok) throw new Error(`Login as ${email}: ${res.status} ${data?.error ?? ""}`);
  return data;
}

// 5. Something on the student's home screen.
const { announcements } = await call("/api/announcements", { as: tid });
if (!announcements.some((a) => a.title === "Welcome to Quest")) {
  await call("/api/announcements", {
    method: "POST",
    as: tid,
    body: { title: "Welcome to Quest", body: "Your first Physics test opens this week. Practise past-year questions from the Practice tab to get ready.", kind: "update", batchIds: [] },
  });
  step("Posted a welcome announcement");
}

console.log(`
Demo logins for App Store Connect (all use the same password):
  Tuition owner: ${emails.owner}
  Teacher:       ${emails.teacher}
  Student:       ${emails.student}
  Password:      ${password}
`);
