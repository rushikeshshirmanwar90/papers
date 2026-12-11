import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// Job data sits in Redis (and its append-only file) until the job runs, so a
// job that carries a secret (an initial password, a one-time code, a password
// hash) seals it: AES-256-GCM, with a key derived from JWT_SECRET, which the
// API and the worker both have. Redis then only ever holds ciphertext.
//
// Changing JWT_SECRET makes sealed jobs still waiting unreadable; they fail
// for good (as if sending had failed) instead of sending something wrong.

export interface Sealed {
  sealed: 1;
  iv: string;
  tag: string;
  data: string;
}

let cached: { secret: string; key: Buffer } | null = null;
function key(): Buffer {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET isn't set: job data can't be sealed.");
  if (cached?.secret !== secret) cached = { secret, key: Buffer.from(hkdfSync("sha256", secret, "quest-jobs", "job-data-v1", 32)) };
  return cached.key;
}

export function seal(value: unknown): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return { sealed: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}

/** The sealed value; throws when it was sealed with another key or changed. */
export function unseal<T>(box: Sealed): T {
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(box.iv, "base64"));
  decipher.setAuthTag(Buffer.from(box.tag, "base64"));
  const json = Buffer.concat([decipher.update(Buffer.from(box.data, "base64")), decipher.final()]).toString("utf8");
  return JSON.parse(json) as T;
}
