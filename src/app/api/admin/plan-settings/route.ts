import { requireAdmin } from "@/lib/admin";
import { readJson, route } from "@/lib/http";
import { DEFAULT_PLAN_SETTINGS, planSettings, readPlanSettings, savePlanSettings } from "@/lib/plan";

export const dynamic = "force-dynamic";

/** The defaults the plan forms start from: plan lengths, grace days, reminder days. */
export const GET = route(async (req) => {
  await requireAdmin(req);
  return { settings: await planSettings(), builtIn: DEFAULT_PLAN_SETTINGS };
});

/**
 * Saves them: { graceDays, reminderDays, presets: [{ code?, label, days | months }], defaultPreset }.
 * Only new registrations and changes use them; no tuition's dates move.
 */
export const PUT = route(async (req) => {
  await requireAdmin(req);
  return { settings: await savePlanSettings(readPlanSettings(await readJson(req))) };
});
