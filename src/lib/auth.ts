import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/admin";
import { HttpError, isObjectId } from "@/lib/http";
import { appInfo } from "@/lib/app-info";
import { accessExpired, planView, type TuitionAccess } from "@/lib/plan-state";
import { programOf, type Role } from "@/lib/school";
import { loadTuitionAccess, sessionUser, tuitionAccess } from "@/lib/session-cache";
import { STUDENT_COOKIE, STUDENT_WEB_HEADER } from "@/lib/student-web-session";
import { TUITION_COOKIE } from "@/lib/tuition-session";
import Tuition, { type TuitionPlan } from "@/models/Tuition";
import User, { type UserDoc } from "@/models/User";

// Logins for the tuition app. Passwords are stored as bcrypt hashes; a login
// returns a signed token (JWT) the app sends as "Authorization: Bearer …".
// Every request re-reads the user, so removing a teacher, disabling a tuition
// or changing a password takes effect at once. The exam routes' requireMember
// reads it through a short cache instead; the writers of those fields forget it.

const TOKEN_LIFETIME = "30d";
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

function secretKey(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    console.error("[auth] JWT_SECRET is missing or shorter than 32 characters");
    throw new HttpError(503, "Logins aren't set up on the server yet.");
  }
  return new TextEncoder().encode(secret);
}

export const hashPassword = (password: string) => bcrypt.hash(password, 10);

// Compared against when the email isn't registered, so a wrong email takes as
// long as a wrong password and doesn't reveal which emails exist.
let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= bcrypt.hash("no-such-user", 10));

export async function signToken(user: Pick<UserDoc, "_id" | "role" | "tuitionId" | "tokenVersion">) {
  return new SignJWT({ role: user.role, tid: String(user.tuitionId), v: user.tokenVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(user._id))
    .setIssuedAt()
    .setExpirationTime(TOKEN_LIFETIME)
    .sign(secretKey());
}

/** The `code` of a 403 for a tuition whose plan has run out (past its grace period): the app shows its plan screen. */
export const PLAN_EXPIRED = "plan_expired";
/** The `code` of a 403 for a tuition owner the admin registered who hasn't chosen a password yet. */
export const SETUP_REQUIRED = "setup_required";

/**
 * Whether a member of this tuition may go on. A turned-off tuition stops
 * everyone. A plan past its grace period stops its teachers and students, and
 * its owner everywhere except their own account (`ownerMaySee`): they still
 * log in, see the plan and renew it.
 */
function checkTuition(access: TuitionAccess | null, role: Role | null, ownerMaySee: boolean, offStatus: 401 | 403) {
  if (!access || !access.active) throw new HttpError(offStatus, "This tuition's account is turned off.");
  if (!accessExpired(access)) return;
  if (role === "tuition") {
    if (ownerMaySee) return;
    throw new HttpError(403, `Your plan has expired. Renew it to keep using ${appInfo().name}.`, PLAN_EXPIRED);
  }
  throw new HttpError(403, `${access.name}'s plan has expired. Please ask your tuition to renew it.`, PLAN_EXPIRED);
}

/** Checks the email and password; returns the user, or throws 401 / 403 / 429. */
export async function checkLogin(email: string, password: string): Promise<UserDoc> {
  const user = await User.findOne({ email }).select("+passwordHash +failedLogins +lockedUntil");
  if (!user) {
    await bcrypt.compare(password, await getDummyHash());
    throw new HttpError(401, "Wrong email or password.");
  }
  // A registered owner's password is random until they set up the account (/api/auth/setup): no password can be right.
  if (user.role === "tuition" && user.accountStatus === "invited") {
    await bcrypt.compare(password, await getDummyHash());
    throw new HttpError(403, "This account isn't set up yet. Tap \"First time? Set up your account\" to get a code.", SETUP_REQUIRED);
  }
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
    throw new HttpError(429, `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`);
  }
  if (!(await bcrypt.compare(password, user.passwordHash))) {
    const failed = user.failedLogins + 1;
    // Record the failed attempt; if the write fails (e.g. Atlas storage full),
    // the user still gets 401 — the counter just doesn't increment.
    await User.updateOne(
      { _id: user._id },
      failed >= MAX_FAILED_LOGINS
        ? { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60000) }
        : { failedLogins: failed }
    ).catch(() => {});
    throw new HttpError(401, "Wrong email or password.");
  }
  if (!user.active) throw new HttpError(403, "This account has been turned off. Ask your tuition.");
  if (user.tuitionId) checkTuition(await loadTuitionAccess(String(user.tuitionId)), user.role ?? null, true, 403);
  // Record the successful login; if the write fails (e.g. Atlas storage quota
  // exceeded) the login still succeeds — lastLoginAt is cosmetic, not
  // security-critical. Resetting failedLogins can also wait for the next write.
  await User.updateOne({ _id: user._id }, { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() }).catch(() => {});
  return user;
}

/** The user fields every request's checks need: all a cached session (requireMember) carries. */
export type SessionUser = Pick<UserDoc, "_id" | "role" | "tuitionId" | "batchId" | "active" | "accountStatus" | "mustChangePassword" | "tokenVersion">;

/** A logged-in account, which may not belong to a tuition yet. */
export interface AccountSession {
  user: UserDoc;
  userId: string;
  role: Role | null;
  tuitionId: string | null;
}

/** A member of a tuition, from requireMember: only the session fields of the user. */
export interface MemberSession {
  user: SessionUser;
  userId: string;
  role: Role;
  tuitionId: string;
}

/** A member of a tuition: a role and a tuition are guaranteed. */
export interface Session extends AccountSession, MemberSession {
  user: UserDoc;
  role: Role;
  tuitionId: string;
}

type TokenClaims = { sub?: string; v?: unknown; tid?: unknown };

/**
 * The login token: the app's "Authorization: Bearer …" header, or else the
 * tuition web console's cookie. The cookie only ever carries a tuition owner's
 * token, and as the browser sends it on its own, changes made with it must
 * come from this site.
 */
async function verifiedToken(req: NextRequest): Promise<TokenClaims> {
  const header = req.headers.get("authorization") ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  // The student web exam names itself with a header; only then is its cookie read (see student-web-session.ts).
  const studentWeb = !header && req.headers.get(STUDENT_WEB_HEADER) === "1";
  const cookie = header ? "" : req.cookies.get(studentWeb ? STUDENT_COOKIE : TUITION_COOKIE)?.value ?? "";
  const token = bearer || cookie;
  if (!token) throw new HttpError(401, "Log in to continue.");
  let claims: TokenClaims & { role?: unknown };
  try {
    claims = (await jwtVerify(token, secretKey(), { algorithms: ["HS256"] })).payload;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(401, "Your login has expired. Log in again.");
  }
  if (!bearer) {
    if (claims.role !== (studentWeb ? "student" : "tuition")) throw new HttpError(401, "Log in to continue.");
    if (req.method !== "GET" && req.method !== "HEAD") {
      const origin = req.headers.get("origin");
      if (!origin || !URL.canParse(origin) || new URL(origin).host !== req.headers.get("host")) {
        throw new HttpError(403, studentWeb ? "That request didn't come from the exam page." : "That request didn't come from the tuition console.");
      }
    }
  }
  return claims;
}

/**
 * Loads the token's user and checks the login is still good. The token names the
 * tuition it was issued for: it is checked alongside loading the user (one round
 * trip instead of two). It only counts if it is still the user's tuition;
 * otherwise the user's own tuition is checked as before.
 */
async function checkedUser<U extends SessionUser>(
  payload: TokenClaims,
  loadUser: (id: string) => Promise<U | null>,
  loadAccess: (id: string) => Promise<TuitionAccess | null>,
  ownerMaySee: boolean
): Promise<U> {
  const tokenTuition = typeof payload.tid === "string" && isObjectId(payload.tid) ? payload.tid : null;
  const [user, tokenTuitionAccess] = await Promise.all([
    payload.sub ? loadUser(payload.sub) : null,
    tokenTuition ? loadAccess(tokenTuition) : null,
  ]);
  if (!user || !user.active || user.tokenVersion !== payload.v) {
    throw new HttpError(401, "Your login has expired. Log in again.");
  }
  if (user.tuitionId) {
    const access = String(user.tuitionId) === tokenTuition ? tokenTuitionAccess : await loadAccess(String(user.tuitionId));
    checkTuition(access, user.role ?? null, ownerMaySee, 401);
  }
  return user;
}

const accountOf = <U extends SessionUser>(user: U) => ({
  user,
  userId: String(user._id),
  role: user.role ?? null,
  tuitionId: user.tuitionId ? String(user.tuitionId) : null,
});

/**
 * Anyone logged in, including people who registered but haven't joined a
 * tuition yet. Only their own account and join requests use this. The owner of
 * a tuition whose plan has expired gets through (to see their plan); nothing
 * else of the tuition's does.
 */
export async function requireAccount(req: NextRequest): Promise<AccountSession> {
  return accountOf(await accountUser(req, true));
}

const accountUser = async (req: NextRequest, ownerMaySee: boolean) =>
  checkedUser<UserDoc>(await verifiedToken(req), (id) => User.findById(id), loadTuitionAccess, ownerMaySee);

/** Header the admin console sends to manage one tuition as its owner would. */
export const ADMIN_TUITION_HEADER = "x-admin-tuition";

/**
 * The admin console managing a tuition: with a valid admin session (cookie,
 * same-origin for changes) and the tuition's id in ADMIN_TUITION_HEADER, the
 * request runs as that tuition's owner account, so every owner route (students,
 * teachers, batches, requests, announcements) works from the console with the
 * same checks. Never applies to app requests: those carry a Bearer token.
 */
async function adminAsTuition(req: NextRequest): Promise<Session | null> {
  const tuitionId = req.headers.get(ADMIN_TUITION_HEADER);
  if (tuitionId === null || req.headers.has("authorization")) return null;
  await requireAdmin(req);
  if (!isObjectId(tuitionId)) throw new HttpError(404, "This tuition was not found.");
  const user = (await User.findOne({ tuitionId, role: "tuition" })) as UserDoc | null;
  if (!user) throw new HttpError(404, "This tuition has no owner login to act as.");
  return { user, userId: String(user._id), role: "tuition", tuitionId };
}

/** Header the app sends to say which workspace a request is made from. */
export const WORKSPACE_HEADER = "x-workspace";

/** The workspaces an account may open: a tuition admin may also open the Teacher one. */
export const workspacesOf = (role: Role | null): Role[] => (role === "tuition" ? ["tuition", "teacher"] : role ? [role] : []);

/**
 * A member of a tuition making the request, or a 401/403. With roles given,
 * anyone else gets a 403.
 *
 * A tuition admin who asks for the Teacher workspace is treated as a teacher for
 * that request: scoped to the batches they teach, with no admin-only routes. The
 * header can only narrow what the account may do; for every other role it is ignored.
 */
export async function requireUser(req: NextRequest, ...roles: Role[]): Promise<Session> {
  const bridged = await adminAsTuition(req);
  if (bridged) {
    if (roles.length && !roles.includes("tuition")) throw new HttpError(403, "Your account can't do this.");
    return bridged;
  }
  return asMember(accountOf(await accountUser(req, false)), req, roles) as Session;
}

/**
 * requireUser for the routes every student calls every few seconds during a
 * test. The checks are the same, but they reuse what the last few seconds'
 * requests read (see session-cache.ts), and `user` carries only SessionUser's
 * fields. Changes that must take effect at once call forgetSession/forgetTuition.
 */
export async function requireMember(req: NextRequest, ...roles: Role[]): Promise<MemberSession> {
  const user = await checkedUser(await verifiedToken(req), sessionUser, tuitionAccess, false);
  return asMember(accountOf(user), req, roles);
}

function asMember<A extends { user: SessionUser; role: Role | null; tuitionId: string | null }>(account: A, req: NextRequest, roles: Role[]) {
  if (!account.role || !account.tuitionId) throw new HttpError(403, "Join a tuition first.");
  if (account.role === "tuition" && req.headers.get(WORKSPACE_HEADER) === "teacher") account.role = "teacher";
  if (roles.length && !roles.includes(account.role)) throw new HttpError(403, "Your account can't do this.");
  if (account.user.mustChangePassword && account.role === "student") {
    throw new HttpError(403, "Change your password first.");
  }
  return account as A & { role: Role; tuitionId: string };
}

/** What the app gets to know about a user. */
export async function publicUser(user: UserDoc) {
  const tuition = user.tuitionId ? await Tuition.findById(user.tuitionId).select("name active plan").lean<{ name: string; active: boolean; plan?: TuitionPlan | null }>() : null;
  const plan = tuition ? planView(tuition) : null;
  return {
    id: String(user._id),
    email: user.email,
    /** null until a tuition accepts them as a student or teacher. */
    role: user.role ?? null,
    /** The workspaces the account may switch between (the app's selector shows for more than one). */
    workspaces: workspacesOf(user.role ?? null),
    emailVerified: user.emailVerified ?? false,
    name: user.name,
    phone: user.phone,
    tuition: { id: user.tuitionId ? String(user.tuitionId) : "", name: tuition?.name ?? "" },
    subjects: user.subjects ?? [],
    program: programOf(user),
    track: user.track ?? null,
    standard: user.standard ?? null,
    batchId: user.batchId ? String(user.batchId) : null,
    parentPhone: user.parentPhone ?? "",
    mustChangePassword: user.mustChangePassword ?? false,
    /**
     * The tuition's plan: all of it for the owner; for anyone else only whether
     * it has expired (they never see plan names or dates). null without a tuition.
     */
    plan: plan ? (user.role === "tuition" ? plan : { state: plan.state === "expired" ? "expired" : "ok" }) : null,
  };
}
