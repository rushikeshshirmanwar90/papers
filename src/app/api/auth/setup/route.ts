import { checkLogin, hashPassword, publicUser, signToken } from "@/lib/auth";
import { checkCode } from "@/lib/email-codes";
import { HttpError, email, password, readJson, route } from "@/lib/http";
import { forgetSession } from "@/lib/session-cache";
import User from "@/models/User";

export const dynamic = "force-dynamic";

/**
 * A registered tuition owner's first login: { email, code, newPassword }. The
 * emailed code proves the email; the new password is the one they log in with
 * from now on. Answers with a login token, as /api/auth/login does.
 */
export const POST = route(async (req) => {
  const body = await readJson(req);
  const address = email(body);
  const next = password(body, "newPassword");
  await checkCode(address, "setup-account", body.code);
  const owner = await User.findOne({ email: address, role: "tuition", accountStatus: "invited" });
  if (!owner || !owner.active) throw new HttpError(400, "This code has expired. Ask for a new one.");
  owner.passwordHash = await hashPassword(next);
  owner.accountStatus = "active";
  owner.emailVerified = true;
  owner.invitationStatus = "sent";
  owner.tokenVersion += 1;
  await owner.save();
  await forgetSession(owner._id);
  // The usual login checks (a suspended tuition can't log in), with the password just chosen.
  const user = await checkLogin(address, next);
  return { token: await signToken(user), user: await publicUser(user) };
});
