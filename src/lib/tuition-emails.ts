import { appInfo, type AppInfo } from "@/lib/app-info";
import { escape, type Mail } from "@/lib/mailer";
import type { Day, PlanView } from "@/lib/plan-state";

// Emails to a tuition's owner about its account and plan
// (docs/tuition-plans/PLAN.md). The app's name, store links and support
// contact come from lib/app-info.ts (the environment): a link that isn't set
// yet is replaced by plain words, never a broken button.

/** "31 Dec 2027". */
export const formatDay = (day: Day) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "Free trial, valid till 14 Jan 2027", or "no end date". */
export function planLine(plan: PlanView) {
  if (!plan.validTill) return "no end date";
  return `${plan.label}, valid till ${formatDay(plan.validTill)}`;
}

const BUTTON = "display:inline-block;margin:0 8px 8px 0;padding:10px 16px;border-radius:8px;background:#23262d;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600";

function downloadParts(app: AppInfo) {
  const stores = [
    app.playStoreUrl ? { name: "Google Play", url: app.playStoreUrl } : null,
    app.appStoreUrl ? { name: "App Store", url: app.appStoreUrl } : null,
  ].filter((s): s is { name: string; url: string } => !!s);
  if (!stores.length) {
    const words = `Download the ${app.name} app from the Google Play Store (Android) or the Apple App Store (iPhone).`;
    return { html: `<p style="margin:0 0 4px">${escape(words)}</p>`, text: words };
  }
  const missing = !app.playStoreUrl ? " It's also on the Google Play Store." : !app.appStoreUrl ? " It's also on the Apple App Store." : "";
  return {
    html: `<p style="margin:0 0 10px">Download the ${escape(app.name)} app:</p><p style="margin:0">${stores.map((s) => `<a href="${escape(s.url)}" style="${BUTTON}">${escape(s.name)}</a>`).join("")}</p>${missing ? `<p style="margin:0;font-size:13px;color:#6b7280">${escape(missing.trim())}</p>` : ""}`,
    text: `Download the ${app.name} app:\n${stores.map((s) => `  ${s.name}: ${s.url}`).join("\n")}${missing ? `\n${missing.trim()}` : ""}`,
  };
}

/** "Need help? Email … · Call … · WhatsApp …", or nothing when no contact is set. */
function supportParts(app: AppInfo) {
  const { email, phone, whatsapp, whatsappUrl } = app.support;
  const html = [
    email ? `email <a href="mailto:${escape(email)}" style="color:#c5603f">${escape(email)}</a>` : null,
    phone ? `call <a href="tel:${escape(phone.replace(/[^\d+]/g, ""))}" style="color:#c5603f">${escape(phone)}</a>` : null,
    whatsapp && whatsappUrl ? `WhatsApp <a href="${escape(whatsappUrl)}" style="color:#c5603f">${escape(whatsapp)}</a>` : null,
  ].filter(Boolean);
  const text = [email ? `email ${email}` : null, phone ? `call ${phone}` : null, whatsapp && whatsappUrl ? `WhatsApp ${whatsapp}` : null].filter(Boolean);
  if (!html.length) return { html: "", text: "" };
  return { html: `Need help? ${html.join(" · ")}.`, text: `Need help? ${text.join(" · ")}.` };
}

function layout(app: AppInfo, title: string, body: string, footer: string) {
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#f6f7f9;font-family:Arial,Helvetica,sans-serif;color:#23262d">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f7f9;padding:32px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e3e6ec;border-radius:12px">
        <tr><td style="padding:28px 28px 8px">
          <p style="margin:0 0 4px;font-size:13px;color:#6b7280">${escape(app.name)}</p>
          <h1 style="margin:0;font-size:22px;line-height:1.3">${escape(title)}</h1>
        </td></tr>
        ${body}
        <tr><td style="padding:12px 28px 28px;font-size:13px;line-height:1.5;color:#6b7280">${footer}</td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

const row = (html: string) => `<tr><td style="padding:8px 28px;font-size:15px;line-height:1.55">${html}</td></tr>`;

export type ReminderKind = "ends_soon" | "expired" | "paused";

/** A plan reminder to the owner (lib/plan-reminders.ts), with a short line for the push notification. */
export function planReminderEmail(opts: { ownerName: string; tuitionName: string; email: string; plan: PlanView; kind: ReminderKind; daysBefore: number }): Mail & { pushBody: string } {
  const app = appInfo();
  const { ownerName, tuitionName, email, plan, kind, daysBefore } = opts;
  const till = formatDay(plan.validTill!);
  const graceEnd = plan.graceEndsOn ? formatDay(plan.graceEndsOn) : null;
  const support = supportParts(app);
  const renew = support.text ? `To renew, contact us. ${support.text.replace(/^Need help\? /, "")}` : `To renew, contact the ${app.name} team.`;
  const renewHtml = support.html ? `To renew, contact us: ${support.html.replace(/^Need help\? /, "")}` : `To renew, contact the ${escape(app.name)} team.`;

  const when = daysBefore <= 0 ? "today" : daysBefore === 1 ? "tomorrow" : `in ${daysBefore} days`;
  const copy =
    kind === "ends_soon"
      ? {
          subject: `Your ${app.name} plan ends ${when}`,
          title: `Your plan ends ${when}`,
          body: `${tuitionName}'s ${plan.label} plan is valid till ${till}. Renew before then so your teachers and students can keep using ${app.name} without a break.`,
          push: `${tuitionName}'s plan is valid till ${till}. Renew to avoid a break.`,
        }
      : kind === "expired"
        ? {
            subject: `Your ${app.name} plan has expired`,
            title: "Your plan has expired",
            body: graceEnd
              ? `${tuitionName}'s ${plan.label} plan ended on ${till}. Everything keeps working until ${graceEnd}; after that your teachers and students can't use ${app.name} until you renew.`
              : `${tuitionName}'s ${plan.label} plan ended on ${till}. Renew to let your teachers and students back in.`,
            push: graceEnd ? `Renew by ${graceEnd} to avoid interruption.` : "Renew to let your teachers and students back in.",
          }
        : {
            subject: `${tuitionName}'s access to ${app.name} is paused`,
            title: "Access paused",
            body: `${tuitionName}'s plan has expired, so its teachers and students can't use ${app.name} now. Your data is safe: renew and everyone is back in at once.`,
            push: "Your plan has expired. Renew to let everyone back in.",
          };

  const html = layout(
    app,
    copy.title,
    [row(`<p style="margin:0 0 12px">Hi ${escape(ownerName)},</p><p style="margin:0">${escape(copy.body)}</p>`), row(`<p style="margin:0">${renewHtml}</p>`)].join("\n"),
    `<p style="margin:0">You're getting this because you run ${escape(tuitionName)} on ${escape(app.name)}. Your plan is also in the app, under Profile.</p>`
  );
  const text = `Hi ${ownerName},\n\n${copy.body}\n\n${renew}\n\nYour plan is also in the app, under Profile.\n\n${app.name}`;
  return { to: email, subject: copy.subject, html, text, pushBody: copy.push };
}

/** Sent when the admin registers a tuition: no password and no code in it; the owner asks for a code in the app. */
export function tuitionWelcomeEmail(opts: { ownerName: string; tuitionName: string; email: string; plan: PlanView }): Mail {
  const app = appInfo();
  const { ownerName, tuitionName, email, plan } = opts;
  const download = downloadParts(app);
  const support = supportParts(app);
  const setup = "First time? Set up your account";
  const subject = `${tuitionName} is now registered on ${app.name}`;

  const planHtml = plan.validTill
    ? `Your plan: <strong>${escape(plan.label ?? "")}</strong>, valid till <strong>${escape(formatDay(plan.validTill))}</strong>.`
    : "";

  const html = layout(
    app,
    `Welcome to ${app.name}`,
    [
      row(`<p style="margin:0 0 12px">Hi ${escape(ownerName)},</p><p style="margin:0">${escape(tuitionName)} is now registered on ${escape(app.name)}. ${planHtml}</p>`),
      row(`<p style="margin:0 0 8px;font-weight:600">Get started in 3 steps</p>
          <ol style="margin:0;padding-left:20px">
            <li style="margin-bottom:10px">${download.html}</li>
            <li style="margin-bottom:10px">Open the app and tap <strong>${escape(setup)}</strong>.</li>
            <li>Enter <strong>${escape(email)}</strong>, type the 6-digit code we email you, and create your password.</li>
          </ol>`),
      row(`<p style="margin:0;padding:12px;background:#faf9f5;border:1px solid #e3e6ec;border-radius:8px">After that you log in with your email and password. Then add your teachers and students from the app.</p>`),
    ].join("\n"),
    `${support.html ? `<p style="margin:0 0 8px">${support.html}</p>` : ""}<p style="margin:0">You're getting this because ${escape(tuitionName)} was registered on ${escape(app.name)} with this email. If that's a mistake, reply to this email.</p>`
  );

  const text = `Hi ${ownerName},

${tuitionName} is now registered on ${app.name}.${plan.validTill ? ` Your plan: ${planLine(plan)}.` : ""}

Get started in 3 steps:

1. ${download.text}
2. Open the app and tap "${setup}".
3. Enter ${email}, type the 6-digit code we email you, and create your password.

After that you log in with your email and password. Then add your teachers and students from the app.
${support.text ? `\n${support.text}\n` : ""}
You're getting this because ${tuitionName} was registered on ${app.name} with this email. If that's a mistake, reply to this email.

${app.name}`;

  return { to: email, subject, html, text };
}
