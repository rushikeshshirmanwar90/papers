import type { Types } from "mongoose";
import { sendMail } from "@/lib/mailer";
import { planView, type PlanView } from "@/lib/plan-state";
import { pushToUsers } from "@/lib/push";
import { planReminderEmail, type ReminderKind } from "@/lib/tuition-emails";
import Tuition, { type TuitionPlan } from "@/models/Tuition";
import User from "@/models/User";

// The daily plan reminders to each tuition's owner (docs/tuition-plans/PLAN.md),
// run by the worker every morning (src/worker/main.ts, PLAN_REMINDERS_CRON):
//   - on the tuition's reminder days before Valid till ("ends in 7 days", "ends tomorrow"),
//   - the day it expires (the grace period starts),
//   - when access pauses (the grace period is over).
// Each goes once per end date (plan.remindersSent); extending the plan starts
// them over. A day the worker missed is caught up the next morning, with only
// the most urgent message, never a pile of them.

export interface DueReminder {
  kind: ReminderKind;
  /** Days before Valid till, for "ends_soon". */
  daysBefore: number;
  /** Marked sent together: the one sent and any older ones it replaces. */
  keys: string[];
}

/** The reminder due now for this plan, if any. Pure: `view` says where the plan stands today. */
export function dueReminder(plan: Pick<TuitionPlan, "reminderDays" | "remindersSent">, view: PlanView): DueReminder | null {
  if (!view.validTill || view.state === "suspended" || view.state === "no_plan") return null;
  const sent = new Set(plan.remindersSent ?? []);
  const key = (name: string) => `${name}:${view.validTill}`;
  if (view.state === "expired") {
    return sent.has(key("paused")) ? null : { kind: "paused", daysBefore: 0, keys: [key("paused"), key("expired")] };
  }
  if (view.state === "grace") {
    return sent.has(key("expired")) || sent.has(key("paused")) ? null : { kind: "expired", daysBefore: 0, keys: [key("expired")] };
  }
  // Before Valid till: daysLeft counts today, so the last day is 0 days before.
  const daysBefore = (view.daysLeft ?? 0) - 1;
  const due = [...(plan.reminderDays ?? [])].filter((d) => daysBefore <= d).map((d) => key(`${d}d`));
  const unsent = due.filter((k) => !sent.has(k));
  return unsent.length ? { kind: "ends_soon", daysBefore, keys: unsent } : null;
}

type Owner = { _id: Types.ObjectId; name: string; email: string };

/** Sends today's reminders; returns how many tuitions were reminded. Never throws for one tuition's failure. */
export async function sendPlanReminders(now: Date | number = Date.now()) {
  const tuitions = await Tuition.find({ active: true, plan: { $ne: null } })
    .select("name active plan")
    .lean<{ _id: Types.ObjectId; name: string; active: boolean; plan?: TuitionPlan | null }[]>();
  let reminded = 0;
  for (const tuition of tuitions) {
    if (!tuition.plan) continue;
    const view = planView(tuition, now);
    const due = dueReminder(tuition.plan, view);
    if (!due) continue;
    // Claimed first, so two workers (or a retry) never send it twice; a failed email is given back.
    const claimed = await Tuition.updateOne(
      { _id: tuition._id, "plan.endsAt": tuition.plan.endsAt, "plan.remindersSent": { $nin: due.keys } },
      { $addToSet: { "plan.remindersSent": { $each: due.keys } } }
    );
    if (!claimed.modifiedCount) continue;
    const owner = await User.findOne({ tuitionId: tuition._id, role: "tuition", active: true }).select("name email").lean<Owner>();
    if (!owner) continue;
    const mail = planReminderEmail({ ownerName: owner.name, tuitionName: tuition.name, email: owner.email, plan: view, kind: due.kind, daysBefore: due.daysBefore });
    try {
      await sendMail(mail);
    } catch (error) {
      console.warn(`[plan-reminders] ${tuition.name}: the email failed, will try again tomorrow:`, error instanceof Error ? error.message : error);
      await Tuition.updateOne({ _id: tuition._id }, { $pull: { "plan.remindersSent": { $in: due.keys } } });
      continue;
    }
    await pushToUsers([owner._id], { title: mail.subject, body: mail.pushBody, data: { tab: "profile" } });
    reminded += 1;
  }
  return { reminded, checked: tuitions.length };
}
