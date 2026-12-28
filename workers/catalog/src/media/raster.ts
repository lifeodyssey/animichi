import { crc32 } from "node:zlib";
import type { AnitabiImagePlan } from "@animichi/contract/anitabi-display";
import { avif, webp } from "./raster-containers";

const MAX_WIDTH_PX = 4096;
const MAX_HEIGHT_PX = { h160: 160, h360: 360 };
const FORMATS = new Map<string, (bytes: DataView, fits: Dimensions) => boolean>([
  ["image/jpeg", jpeg], ["image/png", png], ["image/gif", gif], ["image/webp", webp], ["image/avif", avif],
]);

export type Dimensions = (width: number, height: number) => boolean;

export function rasterType(raw: string | undefined | null): string | null {
  const mime = raw?.split(";", 1)[0]?.trim().toLowerCase();
  return mime && FORMATS.has(mime) ? mime : null;
}

// Read structure, never decompress untrusted pixels. A field extending past
// the buffer raises RangeError, just as a short chunk fails its length check.
export function validRaster(bytes: DataView, mime: string, plan: AnitabiImagePlan): boolean {
  const fits: Dimensions = (width, height) =>
    width > 0 && width <= MAX_WIDTH_PX && height > 0 && height <= MAX_HEIGHT_PX[plan];
  try {
    return FORMATS.get(mime)?.(bytes, fits) === true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

function png(b: DataView, fits: Dimensions): boolean {
  if (!pngHeader(b, fits)) return false;
  let data = false;
  for (const chunk of pngChunks(b)) {
    if (chunk.type === "IDAT" && chunk.size > 0) data = true;
    if (chunk.type === "IEND") return data && chunk.size === 0 && chunk.end === b.byteLength;
  }
  return false;
}

function pngHeader(b: DataView, fits: Dimensions): boolean {
  if (b.getBigUint64(0) !== 0x89504e470d0a1a0an || b.getUint32(8) !== 13) return false;
  return b.getUint32(12) === 0x49484452 && fits(b.getUint32(16), b.getUint32(20));
}

function* pngChunks(b: DataView) {
  for (let pos = 8; pos < b.byteLength;) {
    const size = b.getUint32(pos);
    if (pos + size + 12 > b.byteLength) return;
    const bytes = new Uint8Array(b.buffer, b.byteOffset + pos + 4, 4 + size);
    const type = String.fromCharCode(...bytes.subarray(0, 4));
    if (type === "IHDR" && pos !== 8) return;
    pos += size + 12;
    if (crc32(bytes) !== b.getUint32(pos - 4)) return;
    yield { type, size, end: pos };
  }
}

function jpeg(b: DataView, fits: Dimensions): boolean {
  if (b.getUint16(0) !== 0xffd8 || b.getUint16(b.byteLength - 2) !== 0xffd9) return false;
  let state: "header" | "frame" | "scan" = "header";
  for (const segment of jpegSegments(b)) {
    if (segment.marker === 0xd9) return state === "scan";
    if (segment.marker === 0xda) state = scanState(state);
    if (!segment.frame) continue;
    if (state !== "header" || !fits(segment.frame.width, segment.frame.height)) return false;
    state = "frame";
  }
  return false;
}

function scanState(state: string): "scan" {
  if (state === "header") throw new RangeError("JPEG scan before frame");
  return "scan";
}

function* jpegSegments(b: DataView) {
  for (let pos = 2; pos < b.byteLength;) {
    if (b.getUint8(pos++) !== 0xff) return;
    while (b.getUint8(pos) === 0xff) pos++;
    const marker = b.getUint8(pos++);
    if (marker === 0xd9 && pos === b.byteLength) yield { marker };
    if (marker === 0xd9) return;
    const frame = jpegFrame(b, marker, pos);
    pos = nextMarker(b, marker, pos);
    yield { marker, frame };
  }
}

function nextMarker(b: DataView, marker: number, pos: number): number {
  const size = b.getUint16(pos);
  const end = pos + size;
  if (size < 2 || end > b.byteLength) throw new RangeError("invalid JPEG segment");
  if (marker !== 0xda) return end;
  if (size < 8) throw new RangeError("invalid JPEG scan");
  return scanEnd(b, end);
}

function jpegFrame(b: DataView, marker: number, pos: number) {
  if (marker < 0xc0 || marker > 0xc2) return undefined;
  const components = b.getUint8(pos + 7);
  if (!components || b.getUint16(pos) !== 8 + 3 * components) throw new RangeError("invalid JPEG frame");
  return { width: b.getUint16(pos + 5), height: b.getUint16(pos + 3) };
}

/** Entropy-coded data escapes FF and may contain restart markers. */
function scanEnd(b: DataView, start: number): number {
  for (let i = start; i < b.byteLength; i++) {
    if (b.getUint8(i) !== 0xff) continue;
    const code = b.getUint8(i + 1);
    if (code !== 0 && (code < 0xd0 || code > 0xd7)) return i > start ? i : -1;
    i++;
  }
  return -1;
}

function gif(b: DataView, fits: Dimensions): boolean {
  if (b.byteLength < 6) return false;
  const header = String.fromCharCode(...new Uint8Array(b.buffer, b.byteOffset, 6));
  if (!["GIF87a", "GIF89a"].includes(header) || !fits(b.getUint16(6, true), b.getUint16(8, true))) return false;
  let frame = false;
  let pos = 13 + paletteBytes(b.getUint8(10));
  while (pos < b.byteLength) {
    const type = b.getUint8(pos++);
    if (type === 0x3b) return frame && pos === b.byteLength;
    pos = gifData(b, type, pos, fits);
    if (type === 0x2c) frame = true;
  }
  return false;
}

function gifData(b: DataView, type: number, start: number, fits: Dimensions): number {
  const pos = type === 0x21 ? start + 1 : gifFrame(b, type, start, fits);
  let next = pos;
  while (b.getUint8(next) > 0) next += 1 + b.getUint8(next);
  return next + 1;
}

function gifFrame(b: DataView, type: number, pos: number, fits: Dimensions): number {
  if (type !== 0x2c || !fits(b.getUint16(pos + 4, true), b.getUint16(pos + 6, true))) {
    throw new RangeError("invalid GIF frame");
  }
  const data = pos + 10 + paletteBytes(b.getUint8(pos + 8));
  if (!b.getUint8(data)) throw new RangeError("empty GIF frame");
  return data;
}

function paletteBytes(flags: number): number {
  return flags & 0x80 ? 3 * (2 << (flags & 7)) : 0;
}
