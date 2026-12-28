import type { Dimensions } from "./raster";

function tag(b: DataView, offset: number): string {
  return String.fromCharCode(...new Uint8Array(b.buffer, b.byteOffset + offset, 4));
}

function slice(b: DataView, offset: number, size = b.byteLength - offset): DataView {
  if (offset + size > b.byteLength) throw new RangeError("truncated image");
  return new DataView(b.buffer, b.byteOffset + offset, size);
}

/** RIFF's length excludes its first eight bytes. Chunks are word aligned. */
export function webp(b: DataView, fits: Dimensions): boolean {
  if (!webpHeader(b)) return false;
  let canvas: Size | undefined;
  let frame: Size | undefined;
  for (const { type, data } of chunks(b)) {
    if (type === "VP8X") canvas = canvasSize(data);
    if (type !== "VP8 " && type !== "VP8L") continue;
    if (frame) return false;
    frame = type === "VP8L" ? losslessSize(data) : keyFrameSize(data);
  }
  return validSize(frame, canvas, fits);
}

interface Size {
  width: number;
  height: number;
}

function validSize(frame: Size | undefined, canvas: Size | undefined, fits: Dimensions): boolean {
  if (!frame || !fits(frame.width, frame.height)) return false;
  return !canvas || (canvas.width === frame.width && canvas.height === frame.height);
}

function webpHeader(b: DataView): boolean {
  return tag(b, 0) === "RIFF" && tag(b, 8) === "WEBP" && b.getUint32(4, true) === b.byteLength - 8;
}

function* chunks(b: DataView) {
  for (let pos = 12; pos < b.byteLength;) {
    const type = tag(b, pos);
    const size = b.getUint32(pos + 4, true);
    const data = slice(b, pos + 8, size);
    pos += 8 + size + (size % 2);
    if (pos > b.byteLength) throw new RangeError("missing WebP padding");
    yield { type, data };
  }
}

function canvasSize(data: DataView): Size {
  if (data.byteLength !== 10) throw new RangeError("invalid WebP canvas");
  const width = (data.getUint32(4, true) & 0xffffff) + 1;
  const height = (data.getUint32(6, true) >>> 8) + 1;
  return { width, height };
}

function losslessSize(data: DataView): Size {
  const bits = data.getUint32(1, true);
  if (data.byteLength <= 5 || data.getUint8(0) !== 0x2f || bits >>> 29) {
    throw new RangeError("invalid VP8L header");
  }
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

function keyFrameSize(data: DataView): Size {
  const partitionBytes = (data.getUint32(0, true) & 0xffffff) >>> 5;
  if (data.getUint8(0) & 1 || data.byteLength <= 10 + partitionBytes || (data.getUint32(2) & 0xffffff) !== 0x9d012a) {
    throw new RangeError("invalid VP8 key frame");
  }
  return { width: data.getUint16(6, true) & 0x3fff, height: data.getUint16(8, true) & 0x3fff };
}

/** Traverse only the AVIF property path. Arbitrary mdat text cannot supply dimensions. */
function* boxes(bytes: DataView) {
  for (let pos = 0; pos < bytes.byteLength;) {
    const size = bytes.getUint32(pos);
    if (size < 8 || pos + size > bytes.byteLength) throw new RangeError("invalid AVIF box");
    yield { type: tag(bytes, pos + 4), data: slice(bytes, pos + 8, size - 8) };
    pos += size;
  }
}

function avifHeader(b: DataView): boolean {
  return tag(b, 4) === "ftyp" && tag(b, 8) === "avif" && b.getUint32(0) >= 16;
}

export function avif(b: DataView, fits: Dimensions): boolean {
  if (!avifHeader(b)) return false;
  let pixels = false;
  let dimensions = false;
  for (const { type, data } of boxes(b)) {
    if (type === "mdat" && data.byteLength > 0) pixels = true;
    if (type !== "meta") continue;
    if (!validProperties(slice(data, 4), fits)) return false;
    dimensions = true;
  }
  return pixels && dimensions;
}

function validProperties(meta: DataView, fits: Dimensions): boolean {
  let found = false;
  for (const data of properties(meta)) {
    if (data.byteLength !== 12 || !fits(data.getUint32(4), data.getUint32(8))) return false;
    found = true;
  }
  return found;
}

function* children(parent: DataView, kind: string) {
  for (const { type, data } of boxes(parent)) {
    if (type === kind) yield data;
  }
}

function* properties(meta: DataView) {
  for (const iprp of children(meta, "iprp")) {
    for (const ipco of children(iprp, "ipco")) yield* children(ipco, "ispe");
  }
}
