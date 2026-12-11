import type { Types } from "mongoose";
import TestRoom, { type TestQuestion } from "@/models/TestRoom";

// The questions of open tests, kept in this process after the first load.
// Once a test opens its questions can't change (the edit route refuses), so
// the copy never goes stale; a test not open yet is always read afresh. Used
// by student exam actions (scoring, checking answers) so each one doesn't
// load the whole test, most of which is question text and solutions.

const MAX_TESTS = 50;
const cache = new Map<string, TestQuestion[]>();

export async function questionsOf(room: { _id: Types.ObjectId | string; opensAt: Date }): Promise<TestQuestion[]> {
  const key = String(room._id);
  const hit = cache.get(key);
  if (hit) {
    // Most recently used last, so the oldest goes first.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  // Built by the model (defaults as on any loaded test), then kept as plain objects.
  const doc = await TestRoom.findById(room._id).select("questions");
  const questions = (doc?.toObject().questions ?? []) as TestQuestion[];
  if (room.opensAt.getTime() <= Date.now()) {
    cache.set(key, questions);
    if (cache.size > MAX_TESTS) cache.delete(cache.keys().next().value!);
  }
  return questions;
}

/** For tests. */
export function forgetQuestions() {
  cache.clear();
}
