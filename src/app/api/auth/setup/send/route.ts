import { sendCode } from "@/lib/email-codes";
import { email, readJson, route } from "@/lib/http";
import User from "@/models/User";

export const dynamic = "force-dynamic";

/**
 * Emails the code a registered tuition owner sets up their account with: { email }.
 * Answers the same whether or not the email was registered, so it can't be used
 * to find out who is. Accounts already set up get nothing: they use Forgot password.
 */
export const POST = route(async (req) => {
  const address = email(await readJson(req));
  const owner = await User.findOne({ email: address, role: "tuition", accountStatus: "invited", active: true }).select("name email").lean<{ name: string; email: string }>();
  if (owner) {
    try {
      await sendCode(owner.email, owner.name, "setup-account");
    } catch (error) {
      // A too-soon resend looks like success; a mail failure is worth saying.
      if ((error as { status?: number }).status === 502 || (error as { status?: number }).status === 503) throw error;
    }
  }
  return { ok: true, message: "If this email was registered, a 6-digit code is on its way. It works for 10 minutes." };
});
