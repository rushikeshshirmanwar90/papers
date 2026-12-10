import { requireAdmin } from "@/lib/admin";
import { PEOPLE_FIELDS, peopleFilter, peopleRows, type PersonDoc } from "@/lib/admin-people";
import { route } from "@/lib/http";
import User from "@/models/User";

export const dynamic = "force-dynamic";

/**
 * Finds anyone across all tuitions: ?q= (name, email, phone or parent's phone),
 * ?role=, ?tuitionId=, ?batchId=, ?status= (active | off | locked | invited),
 * ?page= (from 1), ?limit= (default 50, at most 100). Recently active first;
 * `total` counts every match. The same filters download as CSV from ./export.
 */
export const GET = route(async (req) => {
  await requireAdmin(req);
  const params = req.nextUrl.searchParams;
  const limit = Math.min(Math.max(Number(params.get("limit")) || 50, 1), 100);
  const page = Math.max(Number(params.get("page")) || 1, 1);
  const filter = peopleFilter(params);

  const [total, users] = await Promise.all([
    User.countDocuments(filter),
    User.find(filter)
      .select(PEOPLE_FIELDS)
      .sort({ lastLoginAt: -1, createdAt: -1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean<PersonDoc[]>(),
  ]);
  return { total, page, pages: Math.max(1, Math.ceil(total / limit)), users: await peopleRows(users) };
});
