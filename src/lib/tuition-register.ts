import { randomBytes } from "crypto";
import type { Types } from "mongoose";
import type { NextRequest } from "next/server";
import { hashPassword } from "@/lib/auth";
import { badRequest, email, listOf, oneOf, password, text } from "@/lib/http";
import { sendWelcome, type EmailOutcome } from "@/lib/mail-jobs";
import { changePlan, nextPlan, planSettings, readPlanChange } from "@/lib/plan";
import { planView, type PlanView } from "@/lib/plan-state";
import { PROGRAMS } from "@/lib/school";
import { tuitionWelcomeEmail } from "@/lib/tuition-emails";
import type { PlanChangeDoc } from "@/models/PlanChange";
import Tuition, { EXPECTED_STUDENTS, EXPECTED_TEACHERS, TUITION_SOURCES, type TuitionDoc, type TuitionPlan } from "@/models/Tuition";
import User, { type UserDoc } from "@/models/User";

// Registering a tuition from the admin console (docs/tuition-plans/PLAN.md):
// the tuition, its owner's account (invited: no password until they set it up
// in the app with an emailed code), its first plan, and the welcome email.

/** Who the plan history says made a change: the console, or a script with the admin key. */
export const adminBy = (req: NextRequest): PlanChangeDoc["by"] => ({ type: "admin", label: req.headers.has("x-admin-key") ? "Admin script" : "Admin console" });

/** The tuition's own details from a form; only the fields given (for editing). */
export function readTuitionProfile(body: Record<string, unknown>) {
  const out: Partial<Pick<TuitionDoc, "name" | "address" | "phone" | "email" | "city" | "state" | "pincode" | "website" | "gstin" | "programs" | "expectedStudents" | "expectedTeachers" | "source" | "notes">> = {};
  const given = (field: string) => body[field] !== undefined;
  if (given("name")) out.name = text(body, "name", { required: true, max: 120, label: "the tuition's name" })!;
  if (given("address")) out.address = text(body, "address", { max: 300 }) ?? "";
  if (given("phone")) out.phone = text(body, "phone", { max: 20, label: "the tuition's phone" }) ?? "";
  if (given("email")) {
    const contact = text(body, "email", { max: 200, label: "the tuition's email" })?.toLowerCase() ?? "";
    if (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) throw badRequest("Enter the tuition's email in full, like office@example.com.");
    out.email = contact;
  }
  if (given("city")) out.city = text(body, "city", { max: 80 }) ?? "";
  if (given("state")) out.state = text(body, "state", { max: 80 }) ?? "";
  if (given("pincode")) {
    const pin = text(body, "pincode", { max: 6, label: "the PIN code" }) ?? "";
    if (pin && !/^\d{6}$/.test(pin)) throw badRequest("The PIN code has 6 digits.");
    out.pincode = pin;
  }
  if (given("website")) out.website = text(body, "website", { max: 200 }) ?? "";
  if (given("gstin")) {
    const gstin = (text(body, "gstin", { max: 15, label: "the GSTIN" }) ?? "").toUpperCase();
    if (gstin && !/^\d{2}[A-Z0-9]{13}$/.test(gstin)) throw badRequest("A GSTIN has 15 characters and starts with 2 digits.");
    out.gstin = gstin;
  }
  if (given("programs")) out.programs = listOf(body, "programs", PROGRAMS, "what it teaches");
  const choice = <T extends string>(field: string, allowed: readonly T[], label: string) => (body[field] === "" || body[field] === null ? undefined : oneOf(body, field, allowed, label));
  if (given("expectedStudents")) out.expectedStudents = choice("expectedStudents", EXPECTED_STUDENTS, "the number of students");
  if (given("expectedTeachers")) out.expectedTeachers = choice("expectedTeachers", EXPECTED_TEACHERS, "the number of teachers");
  if (given("source")) out.source = choice("source", TUITION_SOURCES, "how they found us");
  if (given("notes")) out.notes = text(body, "notes", { max: 2000 }) ?? "";
  return out;
}

/** The owner's account for the email, or a login nobody can use until it is set up. */
const unusablePassword = () => hashPassword(randomBytes(32).toString("base64url"));

/**
 * Registers a tuition: { name, phone, …profile, adminName, loginEmail, ownerPhone?,
 * plan: { preset, days? | months? | validTill?, startDay?, graceDays?, reminderDays?, note?, payment? },
 * sendWelcome? (default true) }.
 *
 * Without a plan the tuition has no end date. Scripts (scripts/create-tuition.mjs)
 * may still send { password }: the owner then logs in with it at once and gets no email.
 */
export async function registerTuition(body: Record<string, unknown>, by: PlanChangeDoc["by"]) {
  const profile = readTuitionProfile({ ...body, name: body.name ?? "" });
  const adminName = text(body, "adminName", { max: 100, label: "the owner's name" }) ?? profile.name!;
  const loginEmail = email(body, "loginEmail");
  const ownerPhone = text(body, "ownerPhone", { max: 20, label: "the owner's mobile" }) ?? profile.phone ?? "";
  const legacyPassword = body.password !== undefined ? password(body) : null;

  // Everything is checked before anything is written.
  const settings = await planSettings();
  const planInput = body.plan && typeof body.plan === "object" ? readPlanChange({ ...(body.plan as Record<string, unknown>), action: "start" }, settings, ["start"]) : null;
  if (planInput) nextPlan(null, planInput.change, settings);
  if (await User.exists({ email: loginEmail })) throw badRequest("An account with this login email already exists.");

  const tuition = (await Tuition.create({ ...profile, email: profile.email || loginEmail })) as TuitionDoc;
  let owner: UserDoc;
  try {
    owner = (await User.create({
      email: loginEmail,
      passwordHash: legacyPassword ? await hashPassword(legacyPassword) : await unusablePassword(),
      role: "tuition",
      name: adminName,
      phone: ownerPhone,
      tuitionId: tuition._id,
      emailVerified: !!legacyPassword,
      accountStatus: legacyPassword ? "active" : "invited",
      ...(legacyPassword ? {} : { invitationStatus: "pending_send", invitedAt: new Date() }),
    })) as UserDoc;
  } catch (error) {
    // The email was taken after all: don't leave a tuition nobody can log in to.
    await Tuition.deleteOne({ _id: tuition._id });
    throw error;
  }

  const plan = planInput ? await changePlan(tuition._id as Types.ObjectId, { change: planInput.change, note: planInput.note || "Registered", payment: planInput.payment, by }) : planView(tuition);
  const welcome = !legacyPassword && body.sendWelcome !== false ? await sendOwnerWelcome(owner, tuition.name, plan) : null;
  return {
    tuition: { id: String(tuition._id), name: tuition.name },
    login: { email: owner.email, setUp: !!legacyPassword },
    plan,
    welcome,
  };
}

/** Sends (or queues) the welcome email to an owner who hasn't set up their account. */
export async function sendOwnerWelcome(owner: UserDoc, tuitionName: string, plan: PlanView): Promise<EmailOutcome> {
  const mail = tuitionWelcomeEmail({ ownerName: owner.name, tuitionName, email: owner.email, plan });
  await User.updateOne({ _id: owner._id }, { invitationStatus: "pending_send", invitedAt: new Date() });
  return sendWelcome(String(owner._id), mail, `tuition-welcome-${owner._id}-${Date.now()}`);
}

/** Resends the welcome email; refused once the owner has set up their account (they use Forgot password then). */
export async function resendOwnerWelcome(tuitionId: string) {
  const tuition = await Tuition.findById(tuitionId).select("name active plan").lean<{ name: string; active: boolean; plan?: TuitionPlan | null }>();
  if (!tuition) throw badRequest("This tuition was not found.");
  const owner = (await User.findOne({ tuitionId, role: "tuition" })) as UserDoc | null;
  if (!owner) throw badRequest("This tuition has no owner login.");
  if (owner.accountStatus !== "invited") throw badRequest("The owner has already set up their account. They can use \"Forgot password\" in the app.");
  return sendOwnerWelcome(owner, tuition.name, planView(tuition));
}
