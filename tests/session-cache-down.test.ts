// Redis plan step 5d (2b): with Redis down, requireMember reads MongoDB on every
// request, as requireUser does, so a change is seen at once and nothing waits.
// Against a throwaway in-memory MongoDB; nothing listens on Redis's port.
// Run with: npx tsx --test tests/session-cache-down.test.ts
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { NextRequest } from "next/server";

let mongod: MongoMemoryServer | undefined;
let m: Awaited<ReturnType<typeof load>>;

async function load() {
  return {
    auth: await import("@/lib/auth"),
    redis: await import("@/lib/infra/redis"),
    db: await import("@/lib/db"),
    Tuition: (await import("@/models/Tuition")).default,
    User: (await import("@/models/User")).default,
  };
}

const req = (token: string) => new NextRequest("http://localhost:3000/api/tests", { headers: { authorization: `Bearer ${token}` } });

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB = "session_cache_down_test";
  process.env.JWT_SECRET = "session-cache-down-jwt-secret-0123456789ab";
  for (const name of Object.keys(process.env)) if (name.startsWith("REDIS_")) delete process.env[name];
  process.env.REDIS_URL = "redis://127.0.0.1:1";
  m = await load();
  await m.db.connectDB();
});

after(async () => {
  await m.redis.closeRedis();
  await (await import("mongoose")).default.disconnect();
  await mongod?.stop();
});

describe("requireMember with Redis down", () => {
  test("checks MongoDB on every request: turning a student or their tuition off is seen at once, quickly", async () => {
    const tuition = await m.Tuition.create({ name: "Down Classes" });
    const kid = await m.User.create({ email: "kid@test.local", name: "Kid", passwordHash: "x", role: "student", tuitionId: tuition._id, emailVerified: true });
    const token = await m.auth.signToken(kid);

    const started = Date.now();
    const session = await m.auth.requireMember(req(token));
    assert.equal(session.userId, String(kid._id));
    assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);

    await m.Tuition.updateOne({ _id: tuition._id }, { active: false });
    await assert.rejects(m.auth.requireMember(req(token)), { status: 401 });
    await m.Tuition.updateOne({ _id: tuition._id }, { active: true });
    await m.auth.requireMember(req(token));

    await m.User.updateOne({ _id: kid._id }, { active: false });
    await assert.rejects(m.auth.requireMember(req(token)), { status: 401 });
  });
});
