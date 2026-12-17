import { NextResponse } from "next/server";
import { checkLogin, publicUser, requireAccount, signToken } from "@/lib/auth";
import { HttpError, badRequest, email, readJson, route } from "@/lib/http";
import { TUITION_COOKIE, TUITION_SESSION_DAYS } from "@/lib/tuition-session";

export const dynamic = "force-dynamic";

// The tuition web console's login. The owner uses the same email and password
// as in the app; the login token goes in an httpOnly cookie that the owner
// routes (/api/tuition/…, /api/announcements, /api/timetable…) accept.

const cookieOptions = (maxAge: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/",
  maxAge,
});

/** The logged-in owner and their tuition, or a 401. */
export const GET = route(async (req) => {
  const { user, role } = await requireAccount(req);
  if (role !== "tuition") throw new HttpError(401, "Log in to continue.");
  return { user: await publicUser(user) };
});

/** { email, password } → logs a tuition owner in to the web console. */
export const POST = route(async (req) => {
  const body = await readJson(req);
  const address = email(body);
  const password = body.password;
  if (typeof password !== "string" || !password) throw badRequest("Enter your password.");
  const user = await checkLogin(address, password);
  if (user.role !== "tuition") {
    throw new HttpError(403, "This login is for tuition owners. Teachers and students use the app.");
  }
  const res = NextResponse.json({ user: await publicUser(user) });
  res.cookies.set(TUITION_COOKIE, await signToken(user), cookieOptions(TUITION_SESSION_DAYS * 86400));
  return res;
});

/** Logs out of the tuition web console. */
export const DELETE = route(async () => {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(TUITION_COOKIE, "", cookieOptions(0));
  return res;
});
