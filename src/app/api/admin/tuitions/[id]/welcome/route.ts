import { requireAdmin } from "@/lib/admin";
import { isObjectId, notFound, route } from "@/lib/http";
import { resendOwnerWelcome } from "@/lib/tuition-register";

export const dynamic = "force-dynamic";

/** Sends the welcome email to the owner again, while they haven't set up their account. */
export const POST = route<{ params: { id: string } }>(async (req, { params }) => {
  await requireAdmin(req);
  if (!isObjectId(params.id)) throw notFound("This tuition");
  return { welcome: await resendOwnerWelcome(params.id) };
});
