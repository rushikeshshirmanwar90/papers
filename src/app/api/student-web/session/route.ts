import { NextResponse, type NextRequest } from "next/server";
import { checkLogin, publicUser, requireAccount, signToken } from "@/lib/auth";
import { HttpError, badRequest, email, readJson, route } from "@/lib/http";
import { callLive, fromThisSite } from "@/lib/student-web-live";
import { STUDENT_COOKIE, STUDENT_SESSION_DAYS, STUDENT_WEB_HEADER, liveApiOrigin } from "@/lib/student-web-session";

export const dynamic = "force-dynamic";

// The student web exam's login. Students use the same email and password as in
// the app; the login token goes in an httpOnly cookie that the test routes
// accept from the exam page (see student-web-session.ts).
//
// With STUDENT_WEB_LIVE_API set (development only), the login is checked by
// that server instead, and `liveServer` tells the page to send its test calls
// there through /api/student-web/live.

const cookieOptions = (maxAge: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/",
  maxAge,
});

/** Logging in or out from another site is refused. */
function sameSite(req: NextRequest) {
  if (!fromThisSite(req)) throw new HttpError(403, "That request didn't come from the exam page.");
}

type PublicUser = { role?: string | null; tuition?: { id?: string }; mustChangePassword?: boolean };

/** Only a student of a tuition, with a password of their own, may use the web exam. */
function mustBeStudent(user: PublicUser) {
  if (user.role !== "student") throw new HttpError(403, "This login is for students. Teachers and tuitions use the app or the tuition console.");
  if (!user.tuition?.id) throw new HttpError(403, "Join a tuition in the app first.");
  if (user.mustChangePassword) throw new HttpError(403, "Set a new password in the app first, then log in here.");
}

const errorOf = (error: unknown) =>
  error instanceof HttpError ? NextResponse.json({ error: error.message }, { status: error.status }) : NextResponse.json({ error: "Something went wrong. Try again." }, { status: 500 });

// ─── Through the live server (development) ─────────────────────────────────

async function liveGet(req: NextRequest, origin: string) {
  const token = req.cookies.get(STUDENT_COOKIE)?.value;
  if (req.headers.get(STUDENT_WEB_HEADER) !== "1" || !token) return NextResponse.json({ error: "Log in to continue." }, { status: 401 });
  const { status, data } = await callLive(origin, "auth/me", { token });
  if (status !== 200) return NextResponse.json(data, { status });
  const user = data.user as PublicUser;
  if (user?.role !== "student") return NextResponse.json({ error: "Log in to continue." }, { status: 401 });
  return NextResponse.json({ user, liveServer: origin });
}

async function livePost(req: NextRequest, origin: string) {
  try {
    sameSite(req);
    const body = await req.json().catch(() => ({}));
    if (typeof body.password !== "string" || !body.password) throw badRequest("Enter your password.");
    const { status, data } = await callLive(origin, "auth/login", { method: "POST", body: JSON.stringify({ email: body.email, password: body.password }) });
    if (status !== 200) return NextResponse.json({ error: typeof data.error === "string" ? data.error : "Couldn't log in." }, { status });
    mustBeStudent(data.user as PublicUser);
    if (typeof data.token !== "string") throw new HttpError(502, "The live server didn't send a login.");
    const res = NextResponse.json({ user: data.user, liveServer: origin });
    res.cookies.set(STUDENT_COOKIE, data.token, cookieOptions(STUDENT_SESSION_DAYS * 86400));
    return res;
  } catch (error) {
    return errorOf(error);
  }
}

// ─── This server ───────────────────────────────────────────────────────────

/** The logged-in student, or a 401. */
const localGet = route(async (req) => {
  const { user, role } = await requireAccount(req);
  if (role !== "student") throw new HttpError(401, "Log in to continue.");
  return { user: await publicUser(user), liveServer: null };
});

/** { email, password } → logs a student in to the web exam. */
const localPost = route(async (req) => {
  sameSite(req);
  const body = await readJson(req);
  const address = email(body);
  const password = body.password;
  if (typeof password !== "string" || !password) throw badRequest("Enter your password.");
  const user = await checkLogin(address, password);
  const shown = await publicUser(user);
  mustBeStudent(shown);
  const res = NextResponse.json({ user: shown, liveServer: null });
  res.cookies.set(STUDENT_COOKIE, await signToken(user), cookieOptions(STUDENT_SESSION_DAYS * 86400));
  return res;
});

export async function GET(req: NextRequest) {
  const origin = liveApiOrigin();
  return origin ? liveGet(req, origin) : localGet(req, {});
}

export async function POST(req: NextRequest) {
  const origin = liveApiOrigin();
  return origin ? livePost(req, origin) : localPost(req, {});
}

/** Logs out of the web exam. */
export async function DELETE(req: NextRequest) {
  if (!fromThisSite(req)) return NextResponse.json({ error: "That request didn't come from the exam page." }, { status: 403 });
  const res = NextResponse.json({ ok: true });
  res.cookies.set(STUDENT_COOKIE, "", cookieOptions(0));
  return res;
}
