import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_COOKIE, isAdminSession } from "@/lib/admin-session";
import { STUDENT_COOKIE, looksLikeStudentSession } from "@/lib/student-web-session";
import { TUITION_COOKIE, looksLikeTuitionSession } from "@/lib/tuition-session";

// The admin console's pages need an admin session, the tuition console's a
// tuition owner's login, the student web exam's a student's login; everything
// else is untouched.
export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const area = pathname === "/tuition" || pathname.startsWith("/tuition/") ? "tuition"
    : pathname === "/student" || pathname.startsWith("/student/") ? "student"
    : "admin";
  const loginPath = `/${area}/login`;
  if (pathname === loginPath) return NextResponse.next();
  const signedIn = area === "tuition"
    ? await looksLikeTuitionSession(req.cookies.get(TUITION_COOKIE)?.value)
    : area === "student"
    ? await looksLikeStudentSession(req.cookies.get(STUDENT_COOKIE)?.value)
    : await isAdminSession(req.cookies.get(ADMIN_COOKIE)?.value);
  if (signedIn) return NextResponse.next();
  const login = new URL(loginPath, req.url);
  login.searchParams.set("next", pathname + search);
  return NextResponse.redirect(login);
}

export const config = { matcher: ["/admin", "/admin/:path*", "/tuition", "/tuition/:path*", "/student", "/student/:path*"] };
