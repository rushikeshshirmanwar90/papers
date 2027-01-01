import mongoose from "mongoose";
import { requireAdmin } from "@/lib/admin";
import { readJson, route } from "@/lib/http";
import { PLAN_STATES, planView } from "@/lib/plan-state";
import { adminBy, registerTuition } from "@/lib/tuition-register";
import Batch from "@/models/Batch";
import Tuition, { type TuitionPlan } from "@/models/Tuition";
import User from "@/models/User";

export const dynamic = "force-dynamic";

// For the admin console (session cookie) and scripts/create-tuition.mjs
// (X-Admin-Key header matching ADMIN_API_KEY).

/** What the list can be narrowed to: a plan state, or owners who haven't set up their account. */
const FILTERS = [...PLAN_STATES, "not_set_up"] as const;
type Filter = (typeof FILTERS)[number];

/**
 * Every tuition, newest first, with its login email, plan, and how many people it has.
 * ?q= searches names; ?filter= one of FILTERS. `counts` tells how many tuitions are in each.
 */
export const GET = route(async (req) => {
  await requireAdmin(req);
  const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 60);
  const wanted = req.nextUrl.searchParams.get("filter") as Filter | null;
  const filter = q ? { name: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") } : {};
  const tuitions = await Tuition.find(filter).sort({ createdAt: -1 }).lean<{ _id: mongoose.Types.ObjectId; name: string; address: string; phone: string; email: string; city?: string; state?: string; active: boolean; plan?: TuitionPlan | null; createdAt: Date }[]>();
  const tuitionIds = tuitions.map((t) => t._id);
  const counts = await User.aggregate<{ _id: { t: mongoose.Types.ObjectId; r: string }; n: number }>([
    { $match: { tuitionId: { $in: tuitionIds }, role: { $in: ["teacher", "student"] } } },
    { $group: { _id: { t: "$tuitionId", r: "$role" }, n: { $sum: 1 } } },
  ]);
  const owners = await User.find({ role: "tuition", tuitionId: { $in: tuitionIds } })
    .select("tuitionId email name phone accountStatus invitationStatus lastLoginAt")
    .lean<{ tuitionId: mongoose.Types.ObjectId; email: string; name: string; phone: string; accountStatus?: string; invitationStatus?: string; lastLoginAt: Date | null }[]>();
  const batchCounts = await Batch.aggregate<{ _id: mongoose.Types.ObjectId; n: number }>([
    { $match: { tuitionId: { $in: tuitionIds } } },
    { $group: { _id: "$tuitionId", n: { $sum: 1 } } },
  ]);
  const now = Date.now();
  const rows = tuitions.map((t) => {
    const count = (role: string) => counts.find((c) => String(c._id.t) === String(t._id) && c._id.r === role)?.n ?? 0;
    const owner = owners.find((o) => String(o.tuitionId) === String(t._id));
    return {
      id: String(t._id),
      name: t.name,
      address: t.address,
      city: t.city ?? "",
      state: t.state ?? "",
      phone: t.phone,
      email: t.email,
      active: t.active,
      loginEmail: owner?.email ?? null,
      adminName: owner?.name ?? null,
      ownerPhone: owner?.phone ?? "",
      /** false until the owner sets their password in the app. */
      setUp: owner ? owner.accountStatus !== "invited" : false,
      welcomeEmail: owner?.accountStatus === "invited" ? owner.invitationStatus ?? null : null,
      plan: planView(t, now),
      teachers: count("teacher"),
      students: count("student"),
      batches: batchCounts.find((b) => String(b._id) === String(t._id))?.n ?? 0,
      createdAt: t.createdAt,
    };
  });
  const matches = (r: (typeof rows)[number], f: Filter) => (f === "not_set_up" ? !r.setUp : r.plan.state === f);
  const tally = Object.fromEntries(FILTERS.map((f) => [f, rows.filter((r) => matches(r, f)).length])) as Record<Filter, number>;
  return {
    tuitions: wanted && (FILTERS as readonly string[]).includes(wanted) ? rows.filter((r) => matches(r, wanted)) : rows,
    counts: { all: rows.length, ...tally },
  };
});

/**
 * Registers a tuition, its owner's account and its first plan, and emails the
 * owner how to set up their account in the app (see lib/tuition-register.ts).
 */
export const POST = route(async (req) => {
  await requireAdmin(req);
  return registerTuition(await readJson(req), adminBy(req));
});
