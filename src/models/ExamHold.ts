import { Schema, model, models, type Types } from "mongoose";

/**
 * A student's hold on their own attempt while one of their exam actions runs
 * (start, save, submit, scoring, a heartbeat with news): see withStudentLock
 * in lib/test-lock.ts and EXAM_LOCKING_DESIGN.md. Holds of different students
 * never wait for each other; a teacher action on the test waits until none
 * is active. Deleted when the action ends; one left by a crash stops
 * counting at `until`, and MongoDB removes it a minute later.
 */
export interface ExamHold {
  _id: string; // "<testId>:<studentId>"
  testId: Types.ObjectId;
  until: Date;
  token: string;
}

const ExamHoldSchema = new Schema<ExamHold>(
  {
    _id: { type: String, required: true },
    testId: { type: Schema.Types.ObjectId, required: true },
    until: { type: Date, required: true },
    token: { type: String, required: true },
  },
  { versionKey: false }
);

// The teacher's drain: any active hold on this test?
ExamHoldSchema.index({ testId: 1, until: 1 });
// Crash leftovers.
ExamHoldSchema.index({ until: 1 }, { expireAfterSeconds: 60 });

export default models.ExamHold || model<ExamHold>("ExamHold", ExamHoldSchema);
