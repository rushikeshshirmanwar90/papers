import { createHash } from 'node:crypto';
import type { Db } from 'mongodb';

// Explanations kept in MongoDB (pcmb.ai_topic_explanations), so a topic is explained by the model once and
// then served at once: by the offline batch (scripts/explain-batch.mts, level-neutral) and by any live
// generation the app makes. A stored explanation is found by what produced it: prompt version, model, mode,
// the student's level (or neutral), and the exact source passages (their fingerprint) or, for a general
// explanation, the topic. New source text, a new model or a new prompt therefore never serves an old one.
// Nothing about the student is stored.

export const EXPLANATIONS = 'ai_topic_explanations';
export const EXPLANATION_BUILDER = 'quest-explanations-v1';

export type StoreArea = { subject: string; standard?: string; chapter: string; topic: string; title: string };
export type StoredValue = { mode: string; text: string; sections?: unknown[]; notice: string; generated: true; grounded: boolean; source?: unknown; related?: unknown[] };

export function explanationId(promptVersion: number, model: string, mode: string, level: string | null, fingerprint: string | null, area: StoreArea) {
  // A grounded explanation depends on its passages, not on which topic label asked for them; a general one on the topic.
  const subject = fingerprint ? null : [area.subject, area.standard ?? null, area.chapter, area.topic, area.title];
  return createHash('sha256').update(JSON.stringify([promptVersion, model, mode, level ?? 'neutral', fingerprint ?? 'general', subject])).digest('hex');
}

/**
 * The stored explanation for the student's level, else the level-neutral one; null when neither exists or the
 * store is unreachable. One a teacher hid (hiddenAt) is never served. withId: also its id, the content id the
 * app sends back with feedback or a hide.
 */
export async function findExplanation(db: Db, ids: string[]): Promise<StoredValue | null>;
export async function findExplanation(db: Db, ids: string[], withId: true): Promise<{ id: string; value: StoredValue } | null>;
export async function findExplanation(db: Db, ids: string[], withId = false): Promise<StoredValue | { id: string; value: StoredValue } | null> {
  try {
    const found = await db.collection<{ _id: string; value: StoredValue }>(EXPLANATIONS).find({ _id: { $in: ids }, hiddenAt: null }, { projection: { value: 1 }, maxTimeMS: 3000 }).toArray();
    for (const id of ids) {
      const hit = found.find(d => d._id === id);
      if (hit?.value?.text) return withId ? { id, value: hit.value } : hit.value;
    }
  } catch { /* the store is an accelerator: without it the model answers as before */ }
  return null;
}

/** Which explanation answers a topic (a learning cell) at a level and mode: lets a test's insights say "ready" without the model. */
export const TOPIC_INDEX = 'ai_topic_index';
export const topicKey = (k: { cell: string; level: string | null; mode: string; model: string; promptVersion: number }) =>
  createHash('sha256').update(JSON.stringify([k.promptVersion, k.model, k.cell, k.level ?? 'neutral', k.mode])).digest('hex');

export async function recordTopicIndex(db: Db, k: { cell: string; level: string | null; mode: string; model: string; promptVersion: number; contentId: string }) {
  try {
    await db.collection(TOPIC_INDEX).updateOne(
      { _id: topicKey(k) as never },
      { $set: { cell: k.cell, level: k.level, mode: k.mode, model: k.model, promptVersion: k.promptVersion, contentId: k.contentId, at: new Date() } },
      { upsert: true },
    );
  } catch { /* only a status hint */ }
}

/** Keeps a generated explanation; an existing one with the same id is replaced. Failures never reach the student. */
export async function saveExplanation(db: Db, doc: { id: string; value: StoredValue; promptVersion: number; model: string; level: string | null; fingerprint: string | null; area: StoreArea; exam?: string | null; origin: 'live' | 'batch'; cell?: string | null }) {
  try {
    const { id, ...rest } = doc;
    await db.collection(EXPLANATIONS).replaceOne(
      { _id: id as never },
      // Replacing it also clears hiddenAt: a hidden explanation is replaced by a new one.
      { builder: EXPLANATION_BUILDER, ...rest, mode: doc.value.mode, grounded: doc.value.grounded, hiddenAt: null, createdAt: new Date() },
      { upsert: true },
    );
  } catch { /* not kept this time; it is generated again next time */ }
}
