import { requireAdmin } from "@/lib/admin";
import { route } from "@/lib/http";
import { peopleCsv } from "@/lib/people-export";

export const dynamic = "force-dynamic";

/** The people list as a CSV file, with the same filters as /api/admin/users. */
export const GET = route(async (req) => {
  await requireAdmin(req);
  return peopleCsv(req.nextUrl.searchParams);
});
