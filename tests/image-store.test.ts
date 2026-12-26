// Tests for saving uploaded images to the VPS folder (src/lib/imageStore.ts) and
// for saveDiagrams sending a paper's diagrams there.
// Run with: npm test
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { Types } from "mongoose";
// saveDiagrams imports the database module, which needs a URI at load time; nothing connects here.
process.env.MONGODB_URI ??= "mongodb://127.0.0.1:1/pcmb";

type Store = typeof import("@/lib/imageStore");
let store: Store;
let saveDiagrams: typeof import("@/lib/saveDiagrams")["saveDiagrams"];
before(async () => {
  store = await import("@/lib/imageStore");
  ({ saveDiagrams } = await import("@/lib/saveDiagrams"));
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const BASE = "https://quest.devaneclasses.tech/quest-uploads/";
const NAME = /^paper-[0-9a-f]{24}-[0-9a-f]{16}\.(png|jpg)$/;

const saved = { dir: process.env.IMAGE_UPLOAD_DIR, base: process.env.IMAGE_PUBLIC_BASE };
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "quest-uploads-"));
  process.env.IMAGE_UPLOAD_DIR = dir;
  process.env.IMAGE_PUBLIC_BASE = BASE;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
after(() => {
  for (const [key, value] of [["IMAGE_UPLOAD_DIR", saved.dir], ["IMAGE_PUBLIC_BASE", saved.base]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("image store", () => {
  test("saves an image under a new name and returns its public URL", async () => {
    const paperId = new Types.ObjectId().toString();
    const url = await store.saveImage(PNG, { paperId });
    assert.ok(url.startsWith(BASE));
    const name = url.slice(BASE.length);
    assert.match(name, NAME);
    assert.ok(name.startsWith(`paper-${paperId}-`));
    assert.deepEqual(readFileSync(join(dir, name)), PNG);
    assert.deepEqual(readdirSync(dir), [name], "no temporary file is left");
  });

  test("the extension comes from the file's bytes", async () => {
    const url = await store.saveImage(JPEG, { paperId: new Types.ObjectId().toString() });
    assert.match(url, /\.jpg$/);
    assert.equal(store.imageExtension(Buffer.from("GIF89a......")), "gif");
    assert.equal(store.imageExtension(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "webp");
  });

  test("two saves of the same image never share a name", async () => {
    const paperId = new Types.ObjectId().toString();
    const a = await store.saveImage(PNG, { paperId });
    const b = await store.saveImage(PNG, { paperId });
    assert.notEqual(a, b);
    assert.equal(readdirSync(dir).length, 2);
  });

  test("a base URL without a trailing slash still gives a correct URL", async () => {
    process.env.IMAGE_PUBLIC_BASE = BASE.slice(0, -1);
    assert.ok((await store.saveImage(PNG, { paperId: new Types.ObjectId().toString() })).startsWith(BASE));
  });

  test("refuses anything that isn't an image, an empty file, a bad paper id or a file too large", async () => {
    const paperId = new Types.ObjectId().toString();
    await assert.rejects(store.saveImage(Buffer.from("<?php echo 1; ?>"), { paperId }), /not a PNG/);
    await assert.rejects(store.saveImage(Buffer.from("<svg onload=alert(1)>"), { paperId }), /not a PNG/);
    await assert.rejects(store.saveImage(Buffer.alloc(0), { paperId }), /empty/);
    await assert.rejects(store.saveImage(PNG, { paperId: "../../etc/passwd" }), /not a paper id/);
    const big = Buffer.concat([PNG, Buffer.alloc(store.MAX_IMAGE_BYTES)]);
    await assert.rejects(store.saveImage(big, { paperId }), /over the/);
    assert.deepEqual(readdirSync(dir), [], "nothing was written");
  });

  test("throws when uploads to the VPS aren't set up", async () => {
    delete process.env.IMAGE_UPLOAD_DIR;
    assert.equal(store.imageStoreConfig(), null);
    await assert.rejects(store.saveImage(PNG, { paperId: new Types.ObjectId().toString() }), /not set/);
  });

  test("deleting a paper's images removes only that paper's files", async () => {
    const one = new Types.ObjectId().toString();
    const other = new Types.ObjectId().toString();
    await store.saveImage(PNG, { paperId: one });
    await store.saveImage(JPEG, { paperId: one });
    const kept = (await store.saveImage(PNG, { paperId: other })).slice(BASE.length);
    writeFileSync(join(dir, "1-s10.jpg"), JPEG);
    await store.deleteImagesForPaper(one);
    assert.deepEqual(readdirSync(dir).sort(), ["1-s10.jpg", kept].sort());
  });

  test("deleting does nothing when the folder or the setting is missing", async () => {
    process.env.IMAGE_UPLOAD_DIR = join(dir, "missing");
    await store.deleteImagesForPaper(new Types.ObjectId().toString());
    delete process.env.IMAGE_UPLOAD_DIR;
    await store.deleteImagesForPaper(new Types.ObjectId().toString());
  });
});

describe("saveDiagrams", () => {
  test("sends a paper's diagrams to the VPS folder, in order", async () => {
    const paperId = new Types.ObjectId();
    const urls = await saveDiagrams([PNG, JPEG], paperId);
    assert.equal(urls.length, 2);
    assert.match(urls[0], /\.png$/);
    assert.match(urls[1], /\.jpg$/);
    for (const url of urls) assert.ok(url.startsWith(`${BASE}paper-${paperId}-`));
    assert.deepEqual(readFileSync(join(dir, urls[1].slice(BASE.length))), JPEG);
  });
});
