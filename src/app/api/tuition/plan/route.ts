import { requireAccount } from "@/lib/auth";
import { appInfo } from "@/lib/app-info";
import { HttpError, notFound, route } from "@/lib/http";
import { planView } from "@/lib/plan-state";
import Tuition, { type TuitionPlan } from "@/models/Tuition";

export const dynamic = "force-dynamic";

/**
 * The owner's plan and how to renew it (who to contact, for now). Works while
 * the plan is expired, so the app's plan screen can show it; teachers and
 * students never see plans.
 */
export const GET = route(async (req) => {
  const { role, tuitionId } = await requireAccount(req);
  if (role !== "tuition" || !tuitionId) throw new HttpError(403, "Only the tuition's admin can see its plan.");
  const tuition = await Tuition.findById(tuitionId).select("name active plan").lean<{ name: string; active: boolean; plan?: TuitionPlan | null }>();
  if (!tuition) throw notFound("This tuition");
  const app = appInfo();
  return { tuition: { name: tuition.name }, plan: planView(tuition), app: { name: app.name, support: app.support } };
});
