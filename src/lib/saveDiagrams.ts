import type { Types } from "mongoose";
import { saveImage } from "./imageStore";
import { saveFile } from "./storage";

/**
 * Saves the diagram PNGs extracted for a paper and returns their URLs, in the
 * same order as the input buffers. Each goes to the image folder on the VPS
 * (src/lib/imageStore.ts), named after its paper so the paper's images can be
 * deleted with it.
 *
 * If that fails (uploads to the VPS not set up, as in local development, or
 * the disk refuses the file) the diagram is kept in the database instead, so
 * a diagram is never lost and the paper upload never fails because of it.
 */
export async function saveDiagrams(buffers: Buffer[], paperId: Types.ObjectId): Promise<string[]> {
  return Promise.all(
    buffers.map(async (buffer, i) => {
      try {
        return await saveImage(buffer, { paperId: paperId.toString() });
      } catch (err) {
        const filename = `${paperId}-${i}.png`;
        console.warn(`Saving ${filename} on the VPS failed, storing it in the database instead:`, err);
        return saveFile(buffer, { filename, contentType: "image/png", kind: "diagram", paperId });
      }
    })
  );
}
