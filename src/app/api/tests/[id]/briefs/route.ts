import { requireUser } from "@/lib/auth";
import { route } from "@/lib/http";
import { testFor } from "@/lib/tests";
import { testBriefs } from "@/lib/topic-briefs";

export const dynamic = "force-dynamic";

/**
 * Every topic of a test with its AI brief (or why it has none), for the tuition and the teachers of its
 * batch to review from the moment the test is set. Students are refused: briefs come from the solutions.
 */
export const GET = route<{ params: { id: string } }>(async (req, { params }) => {
  const session = await requireUser(req, "tuition", "teacher");
  const { test, canEdit } = await testFor(session, params.id);
  return { ...(await testBriefs(test)), canEdit };
});
