import { Schema, model, models, type Document, type Types } from "mongoose";
import { PROGRAMS, ROLES, STANDARDS, SUBJECTS, TRACKS, type Program, type Role, type SchoolStandard, type SchoolSubject, type Track } from "@/lib/school";

/**
 * Everyone who logs in to the app: a tuition's own account, its teachers and
 * its students, and people who registered but haven't joined a tuition yet
 * (no role, no tuition). Role-specific details sit on the
 * same document (subjects for a teacher; track, class and batch for a student).
 */
export type AccountStatus = "invited" | "active";
export type InvitationStatus = "pending_send" | "sent" | "send_failed";

export interface UserDoc extends Document {
  email: string;
  passwordHash: string;
  /** null until a tuition accepts the person as a student or teacher. */
  role: Role | null;
  name: string;
  phone: string;
  tuitionId: Types.ObjectId | null;
  active: boolean;
  /** Proved by a code sent to the email; accounts made by a tuition or admin start verified. */
  emailVerified: boolean;
  /** Raised on a password change or reset, which signs out every device. */
  tokenVersion: number;
  /** Admin-created students must pick their own password on first login. */
  mustChangePassword: boolean;
  /** "invited" until the student completes their mandatory password change; "active" after. Defaults to "active" for self-registered and existing users. */
  accountStatus: AccountStatus;
  /** Tracks whether the welcome email was accepted by the mail provider. */
  invitationStatus?: InvitationStatus;
  invitedAt?: Date;
  failedLogins: number;
  lockedUntil: Date | null;
  /** Wrong joining codes in a row; too many lock code entry for a while. */
  joinCodeFailures: number;
  joinCodeLockedUntil: Date | null;
  lastLoginAt: Date | null;
  /** A tuition's own account asked (in the app) for its tuition to be deleted; the admin console completes it. */
  deletionRequestedAt: Date | null;
  /** Expo push tokens of the phones the user is logged in on. */
  pushTokens: { token: string; platform: string; updatedAt: Date }[];

  // Teacher
  subjects: SchoolSubject[];

  // Student
  /** What they prepare for. Older students have only `track`: see programOf. */
  program?: Program;
  track?: Track;
  standard?: SchoolStandard;
  batchId?: Types.ObjectId | null;
  parentPhone?: string;

  createdAt: Date;
  updatedAt: Date;
}

const PushTokenSchema = new Schema<UserDoc["pushTokens"][number]>(
  {
    token: { type: String, required: true },
    platform: { type: String, default: "" },
    updatedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const UserSchema = new Schema<UserDoc>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: [...ROLES, null], default: null },
    name: { type: String, required: true, trim: true },
    phone: { type: String, default: "", trim: true },
    tuitionId: { type: Schema.Types.ObjectId, ref: "Tuition", default: null, index: true },
    active: { type: Boolean, default: true },
    emailVerified: { type: Boolean, default: false },
    tokenVersion: { type: Number, default: 0 },
    mustChangePassword: { type: Boolean, default: false },
    accountStatus: { type: String, enum: ["invited", "active"], default: "active" },
    invitationStatus: { type: String, enum: ["pending_send", "sent", "send_failed"] },
    invitedAt: { type: Date },
    failedLogins: { type: Number, default: 0, select: false },
    lockedUntil: { type: Date, default: null, select: false },
    joinCodeFailures: { type: Number, default: 0, select: false },
    joinCodeLockedUntil: { type: Date, default: null, select: false },
    lastLoginAt: { type: Date, default: null },
    deletionRequestedAt: { type: Date, default: null },
    pushTokens: { type: [PushTokenSchema], default: [], select: false },

    subjects: { type: [{ type: String, enum: SUBJECTS }], default: [] },

    program: { type: String, enum: PROGRAMS },
    track: { type: String, enum: TRACKS },
    standard: { type: String, enum: STANDARDS },
    batchId: { type: Schema.Types.ObjectId, ref: "Batch", default: null, index: true },
    parentPhone: { type: String, default: "", trim: true },
  },
  { timestamps: true }
);

UserSchema.index({ tuitionId: 1, role: 1 });
UserSchema.index({ "pushTokens.token": 1 });

export default models.User || model<UserDoc>("User", UserSchema);
