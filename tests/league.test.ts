// Weekly leaderboards (XP_LEVELS_LEADERBOARD_PLAN.md §7): the batch board and the class & exam
// board, ties, late-night XP left out, the 4-student minimum, hiding, last week, the teacher view,
// the routes and the tuition switch. In-memory MongoDB.
// Run with: npm test
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { NextRequest } from "next/server";

let mongod: MongoMemoryReplSet;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    db: await import("@/lib/db"),
    auth: await import("@/lib/auth"),
    award: await import("@/lib/engagement/award"),
    league: await import("@/lib/engagement/league"),
    leagueRoute: await import("@/app/api/league/route"),
    teacherRoute: await import("@/app/api/teacher/league/route"),
    meRoute: await import("@/app/api/engagement/me/route"),
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
    Batch: (await import("@/models/Batch")).default,
    XpEvent: (await import("@/models/XpEvent")).default,
    DailyActivity: (await import("@/models/DailyActivity")).default,
    StudentEngagement: (await import("@/models/StudentEngagement")).default,
    LeagueScore: (await import("@/models/LeagueScore")).default,
  };
}

/** IST time: day offset from Monday 2026-11-09 (week 2026-W46), at hh:mm IST. */
const ist = (day: number, hh = 12, mm = 0) => new Date(Date.UTC(2026, 10, 9 + day, hh, mm) - 5.5 * 3600 * 1000);
type S = { _id: string; tuitionId: string; batchId: string | null; token: string };
const s: Record<string, S> = {};
let tuitionId = "", batchA = "", batchB = "", teacherToken = "", otherTeacherToken = "";
let k = 0;
const give = (who: S, xp: number, at: Date) => m.award.award({ student: who, kind: "test.kind", key: `l:${++k}`, xp, at });
const refOf = async (who: S, board: "batch" | "cohort") => (await m.league.boardsOf(who._id, who.tuitionId)).find((b) => b.board === board)!;

before(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = mongod.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "tests must only run against the in-memory server");
  process.env.MONGODB_URI = uri;
  process.env.MONGODB_DB = "league";
  process.env.JWT_SECRET = "league-test-jwt-secret-0123456789abcdef";
  m = await load();
  await m.db.connectDB();
  await Promise.all([m.XpEvent.init(), m.DailyActivity.init(), m.StudentEngagement.init(), m.LeagueScore.init()]);
  const tuition = await m.Tuition.create({ name: "T" });
  tuitionId = String(tuition._id);
  const teacher = await m.User.create({ email: "t@l.local", name: "Teacher", passwordHash: "x", role: "teacher", tuitionId, emailVerified: true });
  const other = await m.User.create({ email: "o@l.local", name: "Other", passwordHash: "x", role: "teacher", tuitionId, emailVerified: true });
  teacherToken = await m.auth.signToken(teacher);
  otherTeacherToken = await m.auth.signToken(other);
  const batch = (name: string, program: string) =>
    m.Batch.create({ tuitionId, name, program, track: program, standard: "11th", academicYear: "2026-2027", subjects: ["Physics"], teachers: [{ teacherId: teacher._id, subject: "Physics" }] });
  batchA = String((await batch("NEET A", "NEET"))._id);
  batchB = String((await batch("NEET B", "NEET"))._id);
  const batchJ = String((await batch("JEE A", "JEE"))._id);
  const student = async (key: string, batchId: string, program: string) => {
    const u = await m.User.create({ email: `${key}@l.local`, name: key, passwordHash: "x", role: "student", tuitionId, emailVerified: true, program, track: program, standard: "11th", batchId });
    s[key] = { _id: String(u._id), tuitionId, batchId, token: await m.auth.signToken(u) };
  };
  for (const key of ["a1", "a2", "a3", "a4", "a5"]) await student(key, batchA, "NEET");
  await student("b1", batchB, "NEET");
  await student("j1", batchJ, "JEE");
});

after(async () => {
  const mongoose = (await import("mongoose")).default;
  await mongoose.disconnect();
  await mongod?.stop();
});

describe("boards (lib)", () => {
  test("batch and class & exam boards; order by XP, ties to whoever got there first; late night left out", async () => {
    await give(s.a1, 100, ist(0, 10));
    await give(s.a2, 140, ist(0, 11));
    await give(s.a3, 100, ist(0, 9)); // same as a1, reached earlier
    await give(s.a4, 60, ist(1));
    await give(s.a4, 500, ist(2, 1)); // 01:00 IST: XP counts, the league doesn't
    await give(s.b1, 120, ist(1));
    await give(s.j1, 300, ist(1));

    const batch = await m.league.boardView(await refOf(s.a1, "batch"), tuitionId, { viewerId: s.a1._id, at: ist(3) });
    assert.equal(batch.boardName, "NEET A");
    assert.equal(batch.members, 4);
    assert.equal(batch.shown, true);
    assert.deepEqual(batch.top.map((r) => [r.rank, r.name, r.xp, r.you]), [[1, "a2", 140, false], [2, "a3", 100, false], [3, "a1", 100, true], [4, "a4", 60, false]]);
    assert.deepEqual(batch.me, { rank: 3, xp: 100, toNext: 1, hidden: false }, "1 XP passes a3 (equal XP ranks below whoever got there first)");
    assert.equal(batch.endsAt, new Date(Date.UTC(2026, 10, 15, 18, 29, 59, 999)).toISOString(), "Sunday 23:59:59.999 IST");

    const cohort = await m.league.boardView(await refOf(s.a1, "cohort"), tuitionId, { viewerId: s.a1._id, at: ist(3) });
    assert.equal(cohort.boardName, "11th NEET");
    assert.deepEqual(cohort.top.map((r) => r.name), ["a2", "b1", "a3", "a1", "a4"], "both NEET batches; the JEE student is on their own board");
    const totals = await m.StudentEngagement.findOne({ studentId: s.a4._id }).lean<{ totalXp: number }>();
    assert.equal(totals?.totalXp, 560, "late-night XP still counts for levels");
  });

  test("rows show name, level and weekly XP only: no marks, accuracy or tests", async () => {
    const view = await m.league.boardView(await refOf(s.a1, "batch"), tuitionId, { viewerId: s.a1._id, at: ist(3) });
    assert.deepEqual(Object.keys(view.top[0]).sort(), ["level", "name", "rank", "title", "xp", "you"]);
  });

  test("below 4 visible students the board waits; the student still sees their own score", async () => {
    const view = await m.league.boardView(await refOf(s.j1, "batch"), tuitionId, { viewerId: s.j1._id, at: ist(3) });
    assert.equal(view.members, 1);
    assert.equal(view.shown, false);
    assert.deepEqual(view.top, []);
    assert.deepEqual(view.me, { rank: 1, xp: 300, toNext: null, hidden: false });
  });

  test("a hidden student leaves the others' board, keeps a private rank, and teachers still see them", async () => {
    await give(s.a5, 50, ist(0, 8));
    await m.league.setLeagueHidden(s.a2._id, true);
    const ref = await refOf(s.a1, "batch");
    const forA1 = await m.league.boardView(ref, tuitionId, { viewerId: s.a1._id, at: ist(3) });
    assert.deepEqual(forA1.top.map((r) => r.name), ["a3", "a1", "a4", "a5"]);
    assert.equal(forA1.members, 4, "a2 is hidden");
    const forA2 = await m.league.boardView(ref, tuitionId, { viewerId: s.a2._id, at: ist(3) });
    assert.deepEqual(forA2.me, { rank: 1, xp: 140, toNext: null, hidden: true });
    const teacher = await m.league.boardView(ref, tuitionId, { teacher: true, at: ist(3) });
    assert.deepEqual(teacher.top.map((r) => [r.name, r.hidden, r.rank]), [["a2", true, 0], ["a3", false, 1], ["a1", false, 2], ["a4", false, 3], ["a5", false, 4]]);
    // New XP while hidden stays hidden.
    await give(s.a2, 10, ist(4));
    assert.equal((await m.LeagueScore.findOne({ studentId: s.a2._id, board: "batch" }).lean<{ hidden: boolean }>())?.hidden, true);
    await m.league.setLeagueHidden(s.a2._id, false);
  });

  test("batch activity: who earned XP this week, the batch's XP, who hid, who is quiet", async () => {
    const week = await m.league.batchActivity(batchA, tuitionId, { at: ist(3) });
    assert.deepEqual(week, { students: 5, active: 5, totalXp: 100 + 150 + 100 + 60 + 50, hidden: 0, quiet: [] });
    const next = await m.league.batchActivity(batchA, tuitionId, { at: ist(9) });
    assert.deepEqual(next.quiet, ["a1", "a2", "a3", "a4", "a5"], "a new week: everyone is quiet until they earn, listed by name");
    assert.equal(next.active, 0);
  });

  test("next week starts empty; last week's result comes with it", async () => {
    const ref = await refOf(s.a1, "batch");
    await give(s.a1, 30, ist(7));
    const view = await m.league.boardView(ref, tuitionId, { viewerId: s.a1._id, at: ist(8) });
    assert.equal(view.week, "2026-W47");
    assert.deepEqual(view.me, { rank: 1, xp: 30, toNext: null, hidden: false });
    assert.deepEqual(view.lastWeek, { rank: 3, members: 5, xp: 100 });
    const last = await m.league.boardView(ref, tuitionId, { viewerId: s.a1._id, at: ist(8), week: "last" });
    assert.equal(last.week, "2026-W46");
    assert.equal(last.top[0].name, "a2");
  });
});

describe("routes", () => {
  const get = async (route: { GET: (r: NextRequest, c: object) => Promise<Response> }, path: string, token: string) => {
    const res = await route.GET(new NextRequest(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }), {});
    return { status: res.status, body: await res.json() };
  };

  test("GET /api/league: this week's board and the boards to switch between", async () => {
    // Today, outside the late-night hours (00:00–05:00 IST), so it counts whenever the test runs.
    const now = new Date();
    const istHour = new Date(now.getTime() + 5.5 * 3600 * 1000).getUTCHours();
    const daytime = istHour >= 5 ? now : new Date(now.getTime() + (5 - istHour) * 3600 * 1000);
    await give(s.a5, 5, daytime);
    const { status, body } = await get(m.leagueRoute, "/api/league?board=cohort", s.a5.token);
    assert.equal(status, 200);
    assert.equal(body.available, true);
    assert.equal(body.boardName, "11th NEET");
    assert.deepEqual(body.boards, [{ board: "batch", name: "NEET A" }, { board: "cohort", name: "11th NEET" }]);
    assert.equal(body.me.xp, 5);
  });

  test("PATCH /api/engagement/me hides the student", async () => {
    const res = await m.meRoute.PATCH(new NextRequest("http://localhost/api/engagement/me", { method: "PATCH", headers: { authorization: `Bearer ${s.a5.token}`, "content-type": "application/json" }, body: JSON.stringify({ leagueHidden: true }) }), {});
    assert.equal(res.status, 200);
    const { body } = await get(m.leagueRoute, "/api/league", s.a5.token);
    assert.equal(body.me.hidden, true);
    const bad = await m.meRoute.PATCH(new NextRequest("http://localhost/api/engagement/me", { method: "PATCH", headers: { authorization: `Bearer ${s.a5.token}`, "content-type": "application/json" }, body: JSON.stringify({ leagueHidden: "yes" }) }), {});
    assert.equal(bad.status, 400);
  });

  test("teachers see their batch's boards; a teacher who doesn't teach it gets 404", async () => {
    const ok = await get(m.teacherRoute, `/api/teacher/league?batchId=${batchB}&board=cohort`, teacherToken);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.boardName, "11th NEET");
    assert.equal(ok.body.me, null);
    const batch = await get(m.teacherRoute, `/api/teacher/league?batchId=${batchB}`, teacherToken);
    assert.deepEqual(batch.body.activity, { students: 1, active: 0, totalXp: 0, hidden: 0, quiet: ["b1"] }, "b1's XP was in an earlier week");
    assert.equal(ok.body.activity, null, "the class & exam board has no batch activity");
    const no = await get(m.teacherRoute, `/api/teacher/league?batchId=${batchA}`, otherTeacherToken);
    assert.equal(no.status, 404);
    const student = await get(m.teacherRoute, `/api/teacher/league?batchId=${batchA}`, s.a1.token);
    assert.equal(student.status, 403);
  });

  test("a tuition can switch leaderboards off", async () => {
    await m.Tuition.updateOne({ _id: tuitionId }, { $set: { "engagement.leagues": false } });
    const { body } = await get(m.leagueRoute, "/api/league", s.a1.token);
    assert.deepEqual(body, { available: false, reason: "off" });
    await m.Tuition.updateOne({ _id: tuitionId }, { $unset: { "engagement.leagues": 1 } });
  });
});
