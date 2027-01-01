import { UnrecoverableError, type Job } from "bullmq";
import { hashPassword } from "@/lib/auth";
import { enqueueOr, type JobData } from "@/lib/infra/queues";
import { seal, unseal } from "@/lib/infra/seal";
import { deliverMail, isPermanentMailError, sendMail, type Mail } from "@/lib/mailer";
import { forgetSession } from "@/lib/session-cache";
import EmailCode from "@/models/EmailCode";
import User, { type UserDoc } from "@/models/User";

// Emails go through the mail queue, so a request never waits on Gmail. When
// the queue can't take one (Redis or the worker down, QUEUES_DISABLED) it is
// sent in the request as before. Either way the outcome lands in the same
// place: the student's invitationStatus, or the code's EmailCode row.
//
// What the app is told:
//   emailSent:   true when the email was sent OR accepted for sending. Older
//                app builds read only this and show "could not send" on false.
//   emailStatus: "sent" | "queued" | "failed", for builds that know about it.
// A queued email that fails in the end turns invitationStatus to send_failed,
// which the app's student list shows as "Email Not Sent" with a retry button.

export type EmailStatus = "sent" | "queued" | "failed";
export interface EmailOutcome {
  emailSent: boolean;
  emailStatus: EmailStatus;
  emailError: string | null;
}

const sent: EmailOutcome = { emailSent: true, emailStatus: "sent", emailError: null };
const queued: EmailOutcome = { emailSent: true, emailStatus: "queued", emailError: null };
const failed = (error: unknown): EmailOutcome => ({ emailSent: false, emailStatus: "failed", emailError: error instanceof Error ? error.message : "Couldn't send the email." });

// Codes have no priority, so they go first: BullMQ runs jobs without one ahead of prioritized ones.
const BULK = { priority: 10 };
// A code is useless after 10 minutes: three quick tries (now, 5 s, 10 s), not five over 7 minutes.
const CODE_TRIES = { attempts: 3, backoff: { type: "exponential", delay: 5000 } };

/**
 * The welcome email for an account just created (invitationStatus "pending_send"):
 * a student's, or a registered tuition owner's. A resend needs its own jobId:
 * a failed job keeps its id for a day.
 */
export async function sendWelcome(userId: string, mail: Mail, jobId = `welcome-${userId}`): Promise<EmailOutcome> {
  const out = await enqueueOr("mail", "welcome", () => ({ userId, mail: seal(mail) }), async () => {
    try {
      await sendMail(mail);
      await User.updateOne({ _id: userId }, { invitationStatus: "sent" });
      return sent;
    } catch (error) {
      console.error("[students] welcome email failed:", error);
      await User.updateOne({ _id: userId }, { invitationStatus: "send_failed" });
      return failed(error);
    }
  }, { ...BULK, jobId });
  return out.queued ? queued : out.result;
}

/**
 * A fresh invitation with a new temporary password. The password changes only
 * once the email is sent, so a failed email never locks the student out of
 * the previous one.
 */
export async function sendInvitation(student: UserDoc, mail: Mail, password: string): Promise<EmailOutcome> {
  const out = await enqueueOr("mail", "invitation", () => ({ userId: String(student._id), secret: seal({ mail, password }) }), async () => {
    try {
      await sendMail(mail);
    } catch (error) {
      console.error("[students] resend invitation email failed:", error);
      student.invitationStatus = "send_failed";
      await student.save();
      return failed(error);
    }
    student.passwordHash = await hashPassword(password);
    student.tokenVersion += 1;
    student.mustChangePassword = true;
    student.invitationStatus = "sent";
    student.invitedAt = new Date();
    student.failedLogins = 0;
    student.lockedUntil = null;
    await student.save();
    await forgetSession(student._id);
    return sent;
  }, BULK);
  if (!out.queued) return out.result;
  student.invitationStatus = "pending_send";
  await student.save();
  return queued;
}

/** A one-time code email. Throws (as sendMail does) only when sent in the request and that failed. */
export async function sendCodeMail(codeId: string, mail: Mail): Promise<void> {
  await enqueueOr("mail", "code", () => ({ codeId, mail: seal(mail) }), async () => {
    try {
      await sendMail(mail);
    } catch (error) {
      // Not sent: don't count it, so they can ask again at once.
      await EmailCode.deleteOne({ _id: codeId });
      throw error;
    }
  }, { ...CODE_TRIES, jobId: `code-${codeId}` });
}

/** Thrown when retrying can't help: the job fails at once. */
class GiveUp extends Error {}

function open<T>(box: JobData["mail"]["welcome"]["mail"]): T {
  try {
    return unseal<T>(box);
  } catch {
    throw new GiveUp("The job's sealed data can't be read (was JWT_SECRET changed?).");
  }
}

/**
 * Sends, and on the last failed try (or a permanent one) records the failure
 * with `gaveUp` before failing the job for good. An earlier failure throws
 * and BullMQ tries again after the backoff.
 */
async function attempt(job: Job, send: () => Promise<void>, gaveUp: () => Promise<unknown>) {
  try {
    await send();
  } catch (error) {
    const last = error instanceof GiveUp || isPermanentMailError(error) || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    if (!last) throw error;
    await gaveUp();
    throw new UnrecoverableError(error instanceof Error ? error.message : String(error));
  }
}

export const MAIL_HANDLERS = {
  welcome: async (data: JobData["mail"]["welcome"], job: Job) => {
    await attempt(job, () => deliverMail(open<Mail>(data.mail)), () =>
      User.updateOne({ _id: data.userId, invitationStatus: "pending_send" }, { invitationStatus: "send_failed" })
    );
    await User.updateOne({ _id: data.userId, invitationStatus: { $ne: "sent" } }, { invitationStatus: "sent" });
  },

  invitation: async (data: JobData["mail"]["invitation"], job: Job) => {
    let password = "";
    await attempt(job, async () => {
      const secret = open<{ mail: Mail; password: string }>(data.secret);
      password = secret.password;
      await deliverMail(secret.mail);
    }, () => User.updateOne({ _id: data.userId, invitationStatus: "pending_send" }, { invitationStatus: "send_failed" }));
    // Only a student who still hasn't activated the account gets the new password.
    await User.updateOne(
      { _id: data.userId, accountStatus: "invited" },
      { $set: { passwordHash: await hashPassword(password), mustChangePassword: true, invitationStatus: "sent", invitedAt: new Date(), failedLogins: 0, lockedUntil: null }, $inc: { tokenVersion: 1 } }
    );
    await forgetSession(data.userId);
  },

  code: async (data: JobData["mail"]["code"], job: Job) => {
    await attempt(job, () => deliverMail(open<Mail>(data.mail)), () => EmailCode.deleteOne({ _id: data.codeId }));
  },
};
