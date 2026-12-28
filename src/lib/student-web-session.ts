import { decodeJwt, jwtVerify } from "jose";

// The student web exam's login: the student's ordinary login token (the one
// the app gets from /api/auth/login), kept in an httpOnly cookie instead of
// the app's storage. Free of database code so the middleware (edge) can use
// it; the API checks the account itself on every request (see auth.ts).
//
// The API only reads this cookie from requests that carry STUDENT_WEB_HEADER.
// Another site can't add a custom header without a CORS preflight, which this
// API never grants, and the cookie is SameSite=Strict besides; changes must
// also come from this site's origin (checked in auth.ts).

export const STUDENT_COOKIE = "pcmb_student";
export const STUDENT_WEB_HEADER = "x-pcmb-student";
export const STUDENT_SESSION_DAYS = 7;

function key(): Uint8Array | null {
  const secret = process.env.JWT_SECRET;
  return secret && secret.length >= 32 ? new TextEncoder().encode(secret) : null;
}

/**
 * Development only: the web exam on this computer can use another server's API
 * instead of its own, e.g. STUDENT_WEB_LIVE_API=https://quest.devaneclasses.tech
 * in .env.local, to take the tests the app shows (same server, same data)
 * before the web exam is deployed there. Logins and test calls then go through
 * this server to that one (see /api/student-web/live); its database is not used.
 * Ignored in production, where the pages and the API are one server.
 */
export function liveApiOrigin(): string | null {
  const raw = process.env.STUDENT_WEB_LIVE_API?.trim();
  if (!raw || process.env.NODE_ENV === "production") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Whether the cookie holds a signed, unexpired student token. Only a first gate
 * for the student pages: a turned-off account or a changed password is caught
 * by the API, which then sends the page back to login.
 */
export async function looksLikeStudentSession(token: string | undefined): Promise<boolean> {
  if (token && liveApiOrigin()) {
    // Signed by the other server, whose secret this one doesn't have: that server checks it on every call.
    try {
      const claims = decodeJwt(token);
      return claims.role === "student" && (!claims.exp || claims.exp * 1000 > Date.now());
    } catch {
      return false;
    }
  }
  const k = key();
  if (!token || !k) return false;
  try {
    const { payload } = await jwtVerify(token, k, { algorithms: ["HS256"] });
    return payload.role === "student";
  } catch {
    return false;
  }
}
