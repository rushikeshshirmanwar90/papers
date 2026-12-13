import { requireUser } from "@/lib/auth";
import { readJson, route } from "@/lib/http";
import { mustEdit, testFor } from "@/lib/tests";
import { changeBrief } from "@/lib/topic-briefs";

export const dynamic = "force-dynamic";

/** Hides a brief from the test's students, shows it again, or has it written again ({ action }). Only whoever can edit the test. */
export const POST = route<{ params: { id: string; briefId: string } }>(async (req, { params }) => {
  const session = await requireUser(req, "tuition", "teacher");
  const { test, canEdit } = await testFor(session, params.id);
  mustEdit(canEdit);
  const { action } = await readJson(req);
  return changeBrief(test, params.briefId, action);
});
