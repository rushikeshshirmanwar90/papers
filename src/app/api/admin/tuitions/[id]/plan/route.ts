import { requireAdmin } from "@/lib/admin";
import { isObjectId, notFound, readJson, route } from "@/lib/http";
import { changePlan, planHistory, planSettings, readPlanChange } from "@/lib/plan";
import { planView } from "@/lib/plan-state";
import { adminBy } from "@/lib/tuition-register";
import Tuition, { type TuitionPlan } from "@/models/Tuition";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

async function find(id: string) {
  if (!isObjectId(id)) throw notFound("This tuition");
  const tuition = await Tuition.findById(id).select("name active plan").lean<{ name: string; active: boolean; plan?: TuitionPlan | null }>();
  if (!tuition) throw notFound("This tuition");
  return tuition;
}

/** The tuition's plan, its history, and the defaults the forms start from. */
export const GET = route<Ctx>(async (req, { params }) => {
  await requireAdmin(req);
  const tuition = await find(params.id);
  const [history, settings] = await Promise.all([planHistory(params.id), planSettings()]);
  return { plan: planView(tuition), history, settings };
});

/**
 * Changes the plan: { action: "start" | "extend" | "set_end" | "end_now", preset?,
 * days? | months? | validTill?, startDay?, graceDays?, reminderDays?, note?, payment? }
 * (lib/plan.ts readPlanChange). Takes effect on the next request of everyone in the tuition.
 */
export const POST = route<Ctx>(async (req, { params }) => {
  await requireAdmin(req);
  await find(params.id);
  const { change, note, payment } = readPlanChange(await readJson(req), await planSettings(), ["start", "extend", "set_end", "end_now"]);
  const plan = await changePlan(params.id, { change, note, payment, by: adminBy(req) });
  return { plan, history: await planHistory(params.id) };
});
