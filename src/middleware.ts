import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_COOKIE, isAdminSession } from "@/lib/admin-session";
import { TUITION_COOKIE, looksLikeTuitionSession } from "@/lib/tuition-session";

// The admin console's pages need an admin session, the tuition console's a
// tuition owner's login; everything else is untouched.
export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const tuition = pathname === "/tuition" || pathname.startsWith("/tuition/");
  const loginPath = tuition ? "/tuition/login" : "/admin/login";
  if (pathname === loginPath) return NextResponse.next();
  const signedIn = tuition
    ? await looksLikeTuitionSession(req.cookies.get(TUITION_COOKIE)?.value)
    : await isAdminSession(req.cookies.get(ADMIN_COOKIE)?.value);
  if (signedIn) return NextResponse.next();
  const login = new URL(loginPath, req.url);
  login.searchParams.set("next", pathname + search);
  return NextResponse.redirect(login);
}

export const config = { matcher: ["/admin", "/admin/:path*", "/tuition", "/tuition/:path*"] };
