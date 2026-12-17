import { jwtVerify } from "jose";

// The tuition web console's login: the owner's ordinary login token (the one
// the app gets from /api/auth/login), kept in an httpOnly cookie instead of the
// app's storage. Kept free of database code so the middleware (edge) can use it;
// the API checks the account itself on every request (see auth.ts).

export const TUITION_COOKIE = "pcmb_tuition";
export const TUITION_SESSION_DAYS = 7;

function key(): Uint8Array | null {
  const secret = process.env.JWT_SECRET;
  return secret && secret.length >= 32 ? new TextEncoder().encode(secret) : null;
}

/**
 * Whether the cookie holds a signed, unexpired tuition-owner token. Only a
 * first gate for the console's pages: a turned-off account or a changed
 * password is caught by the API, which then sends the page back to login.
 */
export async function looksLikeTuitionSession(token: string | undefined): Promise<boolean> {
  const k = key();
  if (!token || !k) return false;
  try {
    const { payload } = await jwtVerify(token, k, { algorithms: ["HS256"] });
    return payload.role === "tuition";
  } catch {
    return false;
  }
}
