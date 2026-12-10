import { Types } from "mongoose";
import { isObjectId } from "@/lib/http";
import { PROGRAM_INFO, programOf, ROLES, type Program, type Track } from "@/lib/school";
import Batch from "@/models/Batch";
import Tuition from "@/models/Tuition";

// The admin console's people lists: one filter for the on-screen list and its
// CSV export, so a download always holds exactly what the list shows.

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** ?q= (name, email, phone or parent's phone), ?role=, ?tuitionId=, ?batchId=, ?status= (active | off | locked | invited). */
export function peopleFilter(params: URLSearchParams): Record<string, unknown> {
  const q = params.get("q")?.trim().slice(0, 60) ?? "";
  const role = params.get("role");
  const tuitionId = params.get("tuitionId");
  const batchId = params.get("batchId");
  const status = params.get("status");
  const and: Record<string, unknown>[] = [];
  if (q) {
    const re = new RegExp(escape(q), "i");
    and.push({ $or: [{ name: re }, { email: re }, { phone: re }, { parentPhone: re }] });
  }
  if (role && (ROLES as readonly string[]).includes(role)) and.push({ role });
  if (role === "none") and.push({ role: null });
  if (isObjectId(tuitionId)) and.push({ tuitionId: new Types.ObjectId(tuitionId) });
  if (batchId === "none") and.push({ batchId: null });
  else if (isObjectId(batchId)) and.push({ batchId: new Types.ObjectId(batchId) });
  if (status === "active") and.push({ active: true });
  if (status === "off") and.push({ active: false });
  if (status === "locked") and.push({ lockedUntil: { $gt: new Date() } });
  if (status === "invited") and.push({ accountStatus: "invited" });
  return and.length ? { $and: and } : {};
}

export const PEOPLE_FIELDS = "name email phone parentPhone role active lastLoginAt tuitionId batchId subjects program track standard accountStatus emailVerified createdAt +lockedUntil";

export interface PersonDoc {
  _id: Types.ObjectId;
  name: string;
  email: string;
  phone: string;
  parentPhone?: string;
  role: string | null;
  active: boolean;
  lastLoginAt: Date | null;
  tuitionId: Types.ObjectId | null;
  batchId?: Types.ObjectId | null;
  subjects?: string[];
  program?: Program;
  track?: Track;
  standard?: string;
  accountStatus?: string;
  emailVerified?: boolean;
  createdAt: Date;
  lockedUntil?: Date | null;
}

/** The rows as the console shows them, with tuition and batch names filled in. */
export async function peopleRows(users: PersonDoc[]) {
  const [tuitions, batches] = await Promise.all([
    Tuition.find({ _id: { $in: users.map((u) => u.tuitionId).filter(Boolean) } }).select("name active").lean<{ _id: Types.ObjectId; name: string; active: boolean }[]>(),
    Batch.find({ _id: { $in: users.map((u) => u.batchId).filter(Boolean) } }).select("name").lean<{ _id: Types.ObjectId; name: string }[]>(),
  ]);
  const now = new Date();
  return users.map((u) => {
    const t = tuitions.find((x) => String(x._id) === String(u.tuitionId));
    const program = programOf(u);
    return {
      id: String(u._id),
      name: u.name,
      email: u.email,
      phone: u.phone ?? "",
      parentPhone: u.parentPhone ?? "",
      role: (u.role ?? null) as "tuition" | "teacher" | "student" | null,
      active: u.active,
      locked: !!u.lockedUntil && u.lockedUntil > now,
      invited: u.accountStatus === "invited",
      emailVerified: !!u.emailVerified,
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
      subjects: u.subjects ?? [],
      program: program ? PROGRAM_INFO[program].label : null,
      standard: u.standard ?? null,
      batch: u.batchId ? batches.find((b) => String(b._id) === String(u.batchId))?.name ?? null : null,
      tuition: u.tuitionId ? { id: String(u.tuitionId), name: t?.name ?? "", active: t?.active ?? false } : null,
    };
  });
}

export type PersonRow = Awaited<ReturnType<typeof peopleRows>>[number];

/** One CSV cell: quoted when needed, and never read as a formula by a spreadsheet. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
