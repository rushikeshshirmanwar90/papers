import { randomBytes } from "node:crypto";
import { readdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

// Uploaded images (the diagrams cut out of a paper's PDF) are written to a
// folder on the VPS that nginx serves directly:
//
//   IMAGE_UPLOAD_DIR    the folder inside the container, e.g. /data/quest-uploads
//                       (docker-compose.yml mounts /var/www/quest-uploads there)
//   IMAGE_PUBLIC_BASE   the URL that folder is served at,
//                       e.g. https://quest.devaneclasses.tech/quest-uploads/
//
// With either unset (local development) saveImage throws, and the caller keeps
// the image in the database instead.

/** Largest image accepted, the same limit the old Cloudinary uploads had. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** The folder and its public URL, or null when uploads to the VPS aren't set up. */
export function imageStoreConfig(): { dir: string; base: string } | null {
  const dir = process.env.IMAGE_UPLOAD_DIR?.trim();
  const base = process.env.IMAGE_PUBLIC_BASE?.trim();
  if (!dir || !base) return null;
  return { dir, base: base.endsWith("/") ? base : `${base}/` };
}

/** The image type from the file's first bytes, whatever its name claims; null for anything else. */
export function imageExtension(buffer: Buffer): "png" | "jpg" | "gif" | "webp" | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpg";
  if (buffer.length >= 6 && /^GIF8[79]a$/.test(buffer.subarray(0, 6).toString("latin1"))) return "gif";
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString("latin1") === "RIFF" && buffer.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return null;
}

/** File names start with this, so a paper's images can be found and deleted together. */
const paperPrefix = (paperId: string) => `paper-${String(paperId).toLowerCase()}-`;

/**
 * Writes one image for a paper to the VPS folder and returns its public URL.
 * The name is the paper's id plus a random part, so it never overwrites
 * another file and can't be guessed from other names.
 */
export async function saveImage(buffer: Buffer, opts: { paperId: string }): Promise<string> {
  const config = imageStoreConfig();
  if (!config) throw new Error("IMAGE_UPLOAD_DIR and IMAGE_PUBLIC_BASE are not set");
  if (!/^[0-9a-f]{24}$/i.test(String(opts.paperId))) throw new Error(`not a paper id: ${opts.paperId}`);
  if (buffer.length === 0) throw new Error("the image is empty");
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error(`the image is ${buffer.length} bytes, over the ${MAX_IMAGE_BYTES} byte limit`);
  const ext = imageExtension(buffer);
  if (!ext) throw new Error("not a PNG, JPEG, GIF or WebP image");

  const name = `${paperPrefix(opts.paperId)}${randomBytes(8).toString("hex")}.${ext}`;
  const final = path.join(config.dir, name);
  // Written under a temporary name first (nginx serves only names ending in an
  // image extension), then renamed, so a half-written file is never served.
  const temp = path.join(config.dir, `.${name}.part`);
  await writeFile(temp, buffer, { flag: "wx", mode: 0o644 });
  try {
    await rename(temp, final);
  } catch (err) {
    await unlink(temp).catch(() => {});
    throw err;
  }
  return config.base + name;
}

/** Deletes every image saved for a paper. Does nothing when uploads to the VPS aren't set up. */
export async function deleteImagesForPaper(paperId: string): Promise<void> {
  const config = imageStoreConfig();
  if (!config) return;
  const prefix = paperPrefix(paperId);
  let names: string[];
  try {
    names = await readdir(config.dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  await Promise.all(
    names.filter((name) => name.startsWith(prefix)).map((name) =>
      unlink(path.join(config.dir, name)).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") throw err;
      })
    )
  );
}
