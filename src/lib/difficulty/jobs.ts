import mongoose from "mongoose";
import { calibrateAll } from "@/lib/difficulty/run";

// The nightly difficulty calibration (worker, `xp` queue, job "calibrate"). The worker schedules it
// only when DIFFICULTY_CALIBRATION=true (src/worker/main.ts); until then nothing is written and XP
// keeps using the bank's labels. It returns counts only.
export const DIFFICULTY_HANDLERS = {
  calibrate: async () => {
    const r = await calibrateAll(mongoose.connection.db!, { write: true });
    return { withAnswers: r.withAnswers, calibrated: r.calibrated, moved: r.moved.length, written: r.written };
  },
};

/** Whether the worker should schedule the nightly calibration. */
export const calibrationOn = () => process.env.DIFFICULTY_CALIBRATION === "true";
