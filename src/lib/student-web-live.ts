import { NextResponse, type NextRequest } from "next/server";
import { STUDENT_COOKIE, STUDENT_WEB_HEADER } from "@/lib/student-web-session";

// Development only (see liveApiOrigin in student-web-session.ts): the web exam's
// calls passed on to another server's API with the student's login from the
// cookie, as the app makes them. Only the routes a student's test screens use
// are passed on; the browser never talks to that server directly (it sends no
// CORS headers), and never sees the login token.

const TIMEOUT_MS = 20_000;
const OBJECT_ID = "[a-f\\d]{24}";
const ALLOWED = [
  new RegExp(`^tests$`),
  new RegExp(`^tests/${OBJECT_ID}$`, "i"),
  new RegExp(`^tests/${OBJECT_ID}/(start|status|answers|submit|visibility|access)$`, "i"),
];

export const allowedLivePath = (path: string) => ALLOWED.some((rule) => rule.test(path));

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

/** Changes must come from this site (the cookie is sent by the browser on its own). */
export function fromThisSite(req: NextRequest) {
  const origin = req.headers.get("origin");
  return !!origin && URL.canParse(origin) && new URL(origin).host === req.headers.get("host");
}

/** Calls the other server: its JSON answer and status, or a 502 when it can't be reached. */
export async function callLive(origin: string, path: string, init: { method?: string; token?: string; body?: string; search?: string } = {}) {
  try {
    const res = await fetch(`${origin}/api/${path}${init.search ?? ""}`, {
      method: init.method ?? "GET",
      headers: {
        accept: "application/json",
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: init.body,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => ({ error: `The live server answered ${res.status}.` }))) as Record<string, unknown>;
    return { status: res.status, data };
  } catch {
    return { status: 502, data: { error: "Couldn't reach the live server. Check the connection and try again." } as Record<string, unknown> };
  }
}

const MEDIA_KEYS = new Set(["diagramUrls", "explanationDiagramUrls", "optionDiagramUrls"]);

/** Figures the other server names by path ("/quest-uploads/…") are loaded from it, not from this computer. */
export function absoluteMedia(value: unknown, origin: string, media = false): unknown {
  if (typeof value === "string") return media && value.startsWith("/") && !value.startsWith("//") ? `${origin}${value}` : value;
  if (Array.isArray(value)) return value.map((v) => absoluteMedia(v, origin, media));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, absoluteMedia(v, origin, media || MEDIA_KEYS.has(k))]));
  }
  return value;
}

/** Passes one call from the exam page on to the other server. */
export async function passToLive(req: NextRequest, origin: string, segments: string[]) {
  if (req.headers.get(STUDENT_WEB_HEADER) !== "1") return fail(401, "Log in to continue.");
  const token = req.cookies.get(STUDENT_COOKIE)?.value;
  if (!token) return fail(401, "Log in to continue.");
  if (req.method !== "GET" && !fromThisSite(req)) return fail(403, "That request didn't come from the exam page.");
  const path = segments.join("/");
  if (!allowedLivePath(path)) return fail(404, "Not found.");
  const body = req.method === "GET" ? undefined : await req.text();
  const { status, data } = await callLive(origin, path, { method: req.method, token, body: body || undefined, search: req.nextUrl.search });
  return NextResponse.json(absoluteMedia(data, origin), { status });
}
