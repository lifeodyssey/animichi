/**
 * Fail-closed EXIF stripping for share-card photos. JPEGs go through the
 * lossless, strict metadata walker (malformed input rejects rather than
 * passing through); every other image is redrawn on a canvas to drop all
 * metadata. There is no pass-through option: fail closed, never leak GPS/EXIF.
 */

import { stripJpegMetadata } from "../../lib/exif-strip";

/** Strip all metadata from a JPEG byte stream; malformed JPEGs throw. */
export function stripExifFromJpeg(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return stripJpegMetadata(bytes);
}

/** Sanitize an image Blob; fails closed when sanitization cannot be proven. */
export async function stripExif(photo: Blob): Promise<Blob> {
  if (photo.type === "image/jpeg") return await stripJpegBlob(photo);
  if (!photo.type.startsWith("image/")) throw new Error("EXIF stripping requires an image blob");
  return await redrawWithoutMetadata(photo);
}

async function stripJpegBlob(photo: Blob): Promise<Blob> {
  const bytes = new Uint8Array(await photo.arrayBuffer());
  return new Blob([stripJpegMetadata(bytes)], { type: "image/jpeg" });
}

async function redrawWithoutMetadata(photo: Blob): Promise<Blob> {
  assertCanvasSupport();
  const bitmap = await createImageBitmap(photo);
  try {
    return await redrawBitmap(bitmap, photo.type);
  } finally {
    bitmap.close();
  }
}

function assertCanvasSupport(): void {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") {
    throw new Error("Cannot strip EXIF: canvas redraw is unavailable");
  }
}

async function redrawBitmap(bitmap: ImageBitmap, type: string): Promise<Blob> {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("2d canvas context unavailable");
  context.drawImage(bitmap, 0, 0);
  return await canvas.convertToBlob({ type });
}
