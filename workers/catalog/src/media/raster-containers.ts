import { type SampleTable, validItems, validSamples } from "./avif-ranges";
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
  if (tag(b, 12) !== "VP8X") return stillFrame(b, 12, fits);
  const header = slice(b, 20, b.getUint32(16, true));
  const canvas = canvasSize(header);
  if (!fits(canvas.width, canvas.height)) return false;
  const start = 20 + header.byteLength;
  if (header.getUint8(0) & 0x02) return animation(b, start, canvas, fits);
  return stillFrame(b, start, fits, canvas);
}

function stillFrame(b: DataView, start: number, fits: Dimensions, canvas?: Size): boolean {
  let frame: Size | undefined;
  for (const { type, data } of chunks(b, start)) {
    if (type === "VP8X" || type === "ANIM" || type === "ANMF") return false;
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

function* chunks(b: DataView, start: number) {
  for (let pos = start; pos < b.byteLength;) {
    const type = tag(b, pos);
    const size = b.getUint32(pos + 4, true);
    const data = slice(b, pos + 8, size);
    pos += 8 + size + (size % 2);
    if (pos > b.byteLength) throw new RangeError("missing WebP padding");
    yield { type, data };
  }
}

function animation(b: DataView, start: number, canvas: Size, fits: Dimensions): boolean {
  let control = false;
  let frame = false;
  for (const { type, data } of chunks(b, start)) {
    if (type === "ANIM") control = animationControl(data, control);
    if (["VP8X", "VP8 ", "VP8L", "ALPH"].includes(type)) return false;
    if (type !== "ANMF") continue;
    if (!control || !animationFrame(data, canvas, fits)) return false;
    frame = true;
  }
  return frame;
}

function animationControl(data: DataView, previous: boolean): boolean {
  if (previous || data.byteLength !== 6) throw new RangeError("invalid animation control");
  return true;
}

// ANMF stores the origin in two-pixel units, dimensions minus one, then
// embeds a still bitstream whose own dimensions must match the frame.
function animationFrame(data: DataView, canvas: Size, fits: Dimensions): boolean {
  const x = uint24(data, 0) * 2;
  const y = uint24(data, 3) * 2;
  const width = uint24(data, 6) + 1;
  const height = uint24(data, 9) + 1;
  if (x + width > canvas.width || y + height > canvas.height) return false;
  return stillFrame(data, 16, fits, { width, height });
}

function uint24(data: DataView, pos: number): number {
  return data.getUint16(pos, true) + (data.getUint8(pos + 2) << 16);
}

function canvasSize(data: DataView): Size {
  if (data.byteLength !== 10) throw new RangeError("invalid WebP canvas");
  const width = uint24(data, 4) + 1;
  const height = uint24(data, 7) + 1;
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
function* boxes(bytes: DataView, topLevel = false) {
  for (let pos = 0; pos < bytes.byteLength;) {
    const declared = bytes.getUint32(pos);
    // A top-level zero consumes the entire remainder, never a sibling header.
    const size = topLevel && declared === 0 ? bytes.byteLength - pos : declared;
    if (size < 8 || pos + size > bytes.byteLength) throw new RangeError("invalid AVIF box");
    yield { type: tag(bytes, pos + 4), data: slice(bytes, pos + 8, size - 8) };
    pos += size;
  }
}

function avifBrand(b: DataView): "avif" | "avis" | null {
  const end = b.getUint32(0);
  if (end < 16 || end > b.byteLength || end % 4 !== 0 || tag(b, 4) !== "ftyp") return null;
  return compatibleBrand(b, end);
}

// An avis sequence can also advertise a decodable still preview.
function compatibleBrand(b: DataView, end: number): "avif" | "avis" | null {
  let still = false;
  for (let pos = 8; pos < end; pos += 4) {
    if (pos === 12) continue; // minor_version
    const brand = tag(b, pos);
    if (brand === "avis") return "avis";
    if (brand === "avif") still = true;
  }
  return still ? "avif" : null;
}

export function avif(b: DataView, fits: Dimensions): boolean {
  const brand = avifBrand(b);
  if (!brand) return false;
  const { meta, movie, fileBytes } = mediaBoxes(b);
  if (!meta || !validMeta(slice(meta, 4), fits, fileBytes)) return false;
  return movie ? validMovie(movie, fileBytes) : brand === "avif";
}

function mediaBoxes(b: DataView) {
  let fileBytes = 0;
  let meta: DataView | undefined;
  let movie: DataView | undefined;
  for (const { type, data } of boxes(b, true)) {
    if (type === "moof") throw new RangeError("unsupported fragmented AVIF");
    if (type === "mdat" && data.byteLength) fileBytes = b.byteLength;
    if (type === "meta") meta = unique(meta, data);
    if (type === "moov") movie = unique(movie, data);
  }
  return { meta, movie, fileBytes };
}

function unique(previous: DataView | undefined, data: DataView): DataView {
  if (previous) throw new RangeError("duplicate AVIF box");
  return data;
}

function uniqueBoxes(parent: DataView, kinds: string[]) {
  const result = new Map<string, DataView>();
  for (const { type, data } of boxes(parent)) {
    if (!kinds.includes(type)) continue;
    result.set(type, unique(result.get(type), data));
  }
  return result;
}

function validMeta(meta: DataView, fits: Dimensions, fileBytes: number): boolean {
  const items = uniqueBoxes(meta, ["iloc", "idat"]);
  const locations = items.get("iloc");
  if (!locations || !validItems(locations, fileBytes, items.get("idat")?.byteLength ?? 0)) return false;
  return validProperties(meta, fits);
}

function validMovie(movie: DataView, fileBytes: number): boolean {
  let found = false;
  for (const track of children(movie, "trak")) {
    const table = sampleTable(track);
    if (!table || !validSamples(table, fileBytes)) return false;
    found = true;
  }
  return found;
}

function sampleTable(track: DataView): SampleTable | null {
  let parent = track;
  for (const type of ["mdia", "minf", "stbl"]) {
    const child = uniqueBoxes(parent, [type]).get(type);
    if (!child) return null;
    parent = child;
  }
  return sampleBoxes(uniqueBoxes(parent, ["stco", "co64", "stsc", "stsz", "stz2"]));
}

function sampleBoxes(boxes: Map<string, DataView>): SampleTable | null {
  const mapping = boxes.get("stsc");
  const offsets = exclusiveBox(boxes, "stco", "co64");
  const sizes = exclusiveBox(boxes, "stsz", "stz2");
  if (!mapping || !offsets || !sizes) return null;
  return { mapping, offsets, offsetWidth: boxes.has("co64") ? 8 : 4, sizes, compact: boxes.has("stz2") };
}

function exclusiveBox(boxes: Map<string, DataView>, first: string, second: string) {
  if (boxes.has(first) && boxes.has(second)) return null;
  return boxes.get(first) ?? boxes.get(second);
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
