import crypto from "node:crypto";
import { requireUser } from "@/lib/auth";
import { HttpError, route } from "@/lib/http";
import { studentWelcomeEmail } from "@/lib/mailer";
import { sendInvitation } from "@/lib/mail-jobs";
import { batchNames, findMember, studentOut } from "@/lib/tuition";
import Tuition from "@/models/Tuition";

export const dynamic = "force-dynamic";

const PASSWORD_CHARS = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";

function generatePassword(length = 14): string {
  const bytes = crypto.randomBytes(length);
  return Array.from(bytes, (b) => PASSWORD_CHARS[b % PASSWORD_CHARS.length]).join("");
}

/**
 * Resends the invitation email for an admin-created student who hasn't
 * activated their account yet. Generates a new temporary password,
 * invalidating the previous one, and sends a fresh welcome email.
 */
export const POST = route<{ params: { id: string } }>(async (req, { params }) => {
  const { tuitionId } = await requireUser(req, "tuition");
  const student = await findMember(tuitionId, params.id, "student");

  if ((student.accountStatus ?? "active") !== "invited") {
    throw new HttpError(409, "This student has already activated their account.");
  }

  const rawPassword = generatePassword();
  const tuition = await Tuition.findById(tuitionId).select("name").lean<{ name: string }>();
  const tuitionName = tuition?.name ?? "Your Tuition";

  const batchId = student.batchId ? String(student.batchId) : null;
  const names = await batchNames(tuitionId);
  const batchName = batchId ? names.get(batchId) : undefined;
  const batchStatus: "enrolled" | "approval" | "pending" = batchId ? "enrolled" : "pending";

  // Credentials change only after the email provider accepted the message,
  // in the request or in the mail worker (lib/mail-jobs.ts).
  const invitation = await sendInvitation(student, studentWelcomeEmail({
    studentName: student.name,
    tuitionName,
    email: student.email,
    password: rawPassword,
    batchStatus,
    batchName,
  }), rawPassword);

  return {
    student: studentOut(student, names),
    ...invitation,
  };
});
