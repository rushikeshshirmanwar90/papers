// What the emails and the app say about us: the app's name, where to download
// it and how to reach support. All of it comes from the server's environment
// (see infra.env.example), so nothing is fixed in code, and the app reads it
// from the API, so changing it needs no app release. A link or contact that
// isn't set is simply left out.
//
//   APP_NAME            the app's name (default "Quest")
//   PLAY_STORE_URL      Google Play listing (https)
//   APP_STORE_URL       Apple App Store listing (https)
//   SUPPORT_EMAIL       (default: SMTP_USER, the address emails come from)
//   SUPPORT_PHONE       e.g. +91 98765 43210
//   SUPPORT_WHATSAPP    the WhatsApp number, e.g. 919876543210

export interface AppInfo {
  name: string;
  playStoreUrl: string | null;
  appStoreUrl: string | null;
  support: {
    email: string | null;
    phone: string | null;
    /** A wa.me link for the WhatsApp number. */
    whatsappUrl: string | null;
    whatsapp: string | null;
  };
}

const setting = (name: string) => process.env[name]?.trim() || null;

/** An https link, or null (an unset or malformed one is left out rather than shown broken). */
function httpsUrl(name: string) {
  const value = setting(name);
  if (!value) return null;
  if (!URL.canParse(value) || new URL(value).protocol !== "https:") {
    console.warn(`[app-info] ${name} isn't an https link; leaving it out`);
    return null;
  }
  return value;
}

export function appInfo(): AppInfo {
  const whatsapp = setting("SUPPORT_WHATSAPP");
  const digits = whatsapp?.replace(/\D/g, "") ?? "";
  return {
    name: setting("APP_NAME") ?? "Quest",
    playStoreUrl: httpsUrl("PLAY_STORE_URL"),
    appStoreUrl: httpsUrl("APP_STORE_URL"),
    support: {
      email: setting("SUPPORT_EMAIL") ?? setting("SMTP_USER"),
      phone: setting("SUPPORT_PHONE"),
      whatsapp,
      whatsappUrl: digits.length >= 8 ? `https://wa.me/${digits}` : null,
    },
  };
}
