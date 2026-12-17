import { requireUser } from "@/lib/auth";
import { badRequest, route } from "@/lib/http";
import { peopleCsv } from "@/lib/people-export";

export const dynamic = "force-dynamic";

/**
 * The tuition's own students or teachers as a CSV file: ?role=student|teacher,
 * and for students ?batchId= (or "none") and ?status=invited|active|off.
 * Always only this tuition's people.
 */
export const GET = route(async (req) => {
  const { tuitionId } = await requireUser(req, "tuition");
  const given = req.nextUrl.searchParams;
  const role = given.get("role");
  if (role !== "student" && role !== "teacher") throw badRequest("Ask for role=student or role=teacher.");
  const params = new URLSearchParams({ role, tuitionId });
  for (const key of ["batchId", "status", "q"]) {
    const value = given.get(key);
    if (value) params.set(key, value);
  }
  return peopleCsv(params);
});
