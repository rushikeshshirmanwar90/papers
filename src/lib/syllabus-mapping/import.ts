import type { Db } from "mongodb";
import { BUILDER, type MappingRecord } from "./build";
import { MAPPINGS } from "./resolve";

// Writes built records into ai_syllabus_mappings. Idempotent: a record is
// keyed by (kind, identity, versionId), the unique index the AiMapping model
// already declares, and is written only when its sourceHash changed. Records
// this builder wrote before that are no longer produced are reported as stale
// and removed only on request. Records written by anything else are never
// touched.

const key = (r: { kind: string; identity: string; versionId: string }) => `${r.kind}\u0000${r.identity}\u0000${r.versionId}`;

export async function planImport(db: Db, records: MappingRecord[]) {
  const existing = await db.collection(MAPPINGS)
    .find({ "data.builder": BUILDER }, { projection: { _id: 0, kind: 1, identity: 1, versionId: 1, sourceHash: 1 } })
    .toArray();
  const before = new Map(existing.map((r) => [key(r as never), r.sourceHash as string]));
  const wanted = new Set(records.map(key));
  const insert = records.filter((r) => !before.has(key(r)));
  const update = records.filter((r) => before.has(key(r)) && before.get(key(r)) !== r.sourceHash);
  const unchanged = records.length - insert.length - update.length;
  const stale = existing.filter((r) => !wanted.has(key(r as never))).map((r) => ({ kind: r.kind as string, identity: r.identity as string, versionId: r.versionId as string }));
  return { insert, update, unchanged, stale };
}

export async function applyImport(db: Db, records: MappingRecord[], { prune = false } = {}) {
  const plan = await planImport(db, records);
  const collection = db.collection(MAPPINGS);
  // Same indexes as models/AiLearning.ts mappingSchema (autoIndex is off there).
  await collection.createIndex({ kind: 1, identity: 1, versionId: 1 }, { unique: true });
  await collection.createIndex({ kind: 1, synthetic: 1, versionId: 1, standard: 1, subject: 1 });
  const writes = [...plan.insert, ...plan.update].map((r) => ({
    updateOne: { filter: { kind: r.kind, identity: r.identity, versionId: r.versionId }, update: { $set: r }, upsert: true },
  }));
  if (writes.length) await collection.bulkWrite(writes, { ordered: true });
  let removed = 0;
  if (prune && plan.stale.length) {
    removed = (await collection.deleteMany({ "data.builder": BUILDER, $or: plan.stale })).deletedCount;
  }
  return { inserted: plan.insert.length, updated: plan.update.length, unchanged: plan.unchanged, stale: plan.stale.length, removed };
}

/** Only a loopback MongoDB may receive an import in this milestone: never the app's hosted database. */
export function assertTestTarget(uri: string) {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new Error("The target must be a MongoDB URI.");
  }
  if (url.protocol !== "mongodb:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Refusing to write: the target must be a loopback mongodb:// test database.");
  }
  const name = url.pathname.replace(/^\//, "");
  if (!name || name === "pcmb") throw new Error("Refusing to write: name a separate test database (not pcmb).");
  return name;
}
