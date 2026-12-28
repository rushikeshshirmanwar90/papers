import { NextResponse, type NextRequest } from "next/server";
import { passToLive } from "@/lib/student-web-live";
import { liveApiOrigin } from "@/lib/student-web-session";

export const dynamic = "force-dynamic";

// Development only: the web exam's test calls, passed on to the server named by
// STUDENT_WEB_LIVE_API (see student-web-live.ts). Without that setting this
// route doesn't exist.

type Ctx = { params: { path: string[] } };

const handle = (req: NextRequest, { params }: Ctx) => {
  const origin = liveApiOrigin();
  if (!origin) return NextResponse.json({ error: "Not found." }, { status: 404 });
  return passToLive(req, origin, params.path ?? []);
};

export const GET = handle;
export const POST = handle;
export const PUT = handle;
