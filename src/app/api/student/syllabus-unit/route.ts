import { requireUser } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import { route } from "@/lib/http";
import { learningUnit } from "@/lib/syllabus-mapping/learning";

export const dynamic = "force-dynamic";

/**
 * One syllabus unit's learning material: ?id=<node ID> (the Syllabus tab's
 * learning page ID). Its NCERT chapter and sections with their mapping status,
 * and how many of the bank's questions it has per pool, type and difficulty.
 * No textbook text and no questions are sent; an ID outside the student's own
 * syllabus gets only a status.
 */
export const GET = route(async (req) => {
  const { user } = await requireUser(req, "student");
  const { connection } = await connectDB();
  return learningUnit(connection.db!, user, req.nextUrl.searchParams.get("id"));
});
