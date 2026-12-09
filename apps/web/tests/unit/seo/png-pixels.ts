import { inflateSync } from "node:zlib";

/**
 * The pixels of a PNG, decoded with nothing but zlib: enough to tell real
 * artwork from a flat placeholder. Supported: 8-bit samples, not interlaced, in
 * every colour type — greyscale, truecolour, palette, and greyscale or
 * truecolour with alpha — with a `tRNS` chunk read for the first three. Any
 * other PNG (16-bit or 1/2/4-bit samples, Adam7 interlacing) throws
 * "Unsupported PNG" instead of being misread.
 */
export interface PngPixels {
  readonly width: number;
  readonly height: number;
  /** One `[r, g, b, a]` per pixel, row by row; `a` is 255 where the pixel is opaque. */
  readonly rgba: readonly Rgba[];
}

export type Rgba = readonly [number, number, number, number];

const SIGNATURE_BYTES = 8;
const SUPPORTED_DEPTH = 8;
const OPAQUE = 255;
/** Bytes a pixel takes, by PNG colour type, at 8-bit depth. */
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

interface Chunks {
  readonly header: Buffer;
  readonly palette: Buffer;
  readonly transparency: Buffer | undefined;
  readonly data: Buffer;
}

function readChunks(png: Buffer): Chunks {
  const found = new Map<string, Buffer>(), data: Buffer[] = [];
  for (let at = SIGNATURE_BYTES; at < png.length;) {
    const length = png.readUInt32BE(at), type = png.toString("latin1", at + 4, at + 8), body = png.subarray(at + 8, at + 8 + length);
    if (type === "IDAT") data.push(body);
    else found.set(type, body);
    at += length + 12;
  }
  return { header: found.get("IHDR") ?? Buffer.alloc(0), palette: found.get("PLTE") ?? Buffer.alloc(0), transparency: found.get("tRNS"), data: inflateSync(Buffer.concat(data)) };
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft, toLeft = Math.abs(estimate - left), toUp = Math.abs(estimate - up), toUpLeft = Math.abs(estimate - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  return toUp <= toUpLeft ? up : upLeft;
}

/** Undo one row's filter in place, against the already-restored row above. */
function unfilterRow(filter: number, row: Buffer, above: Buffer, step: number): void {
  for (let i = 0; i < row.length; i++) {
    const left = i >= step ? (row[i - step] ?? 0) : 0, up = above[i] ?? 0, upLeft = i >= step ? (above[i - step] ?? 0) : 0;
    const predictors = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)];
    row[i] = ((row[i] ?? 0) + (predictors[filter] ?? 0)) & 0xff;
  }
}

type Sampler = (row: Buffer, at: number) => Rgba;

const byteAt = (bytes: Buffer | undefined, at: number) => bytes?.[at] ?? 0;

/** A `tRNS` chunk on a greyscale or truecolour image names one colour, in 16-bit samples, that is transparent. */
function keyedAlpha(key: Buffer | undefined, samples: readonly number[]): number {
  if (key === undefined) return OPAQUE;
  if (key.length < samples.length * 2) throw new Error(`Malformed PNG: a tRNS colour key needs ${String(samples.length * 2)} bytes, found ${String(key.length)}`);
  return samples.every((sample, i) => key.readUInt16BE(i * 2) === sample) ? 0 : OPAQUE;
}

const SAMPLERS: Readonly<Record<number, (chunks: Chunks) => Sampler>> = {
  0: ({ transparency }) => (row, at) => { const grey = byteAt(row, at); return [grey, grey, grey, keyedAlpha(transparency, [grey])]; },
  2: ({ transparency }) => (row, at) => { const [r, g, b] = [byteAt(row, at), byteAt(row, at + 1), byteAt(row, at + 2)]; return [r, g, b, keyedAlpha(transparency, [r, g, b])]; },
  3: ({ palette, transparency }) => (row, at) => { const index = byteAt(row, at); return [byteAt(palette, index * 3), byteAt(palette, index * 3 + 1), byteAt(palette, index * 3 + 2), transparency?.[index] ?? OPAQUE]; },
  4: () => (row, at) => { const grey = byteAt(row, at); return [grey, grey, grey, byteAt(row, at + 1)]; },
  6: () => (row, at) => [byteAt(row, at), byteAt(row, at + 1), byteAt(row, at + 2), byteAt(row, at + 3)],
};

function samplerFor(chunks: Chunks): { readonly sample: Sampler; readonly step: number } {
  const depth = chunks.header[8], colourType = chunks.header[9] ?? -1, interlace = chunks.header[12];
  const step = CHANNELS[colourType], sampler = SAMPLERS[colourType];
  if (depth !== SUPPORTED_DEPTH || interlace !== 0 || step === undefined || sampler === undefined) {
    throw new Error(`Unsupported PNG: ${String(depth)}-bit samples, colour type ${String(colourType)}, interlace ${String(interlace)}; only 8-bit, non-interlaced PNGs are read`);
  }
  return { sample: sampler(chunks), step };
}

export function decodePng(png: Buffer): PngPixels {
  const chunks = readChunks(png), { sample, step } = samplerFor(chunks);
  const width = chunks.header.readUInt32BE(0), height = chunks.header.readUInt32BE(4), stride = width * step, rgba: Rgba[] = [];
  let above = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1), row = Buffer.from(chunks.data.subarray(start + 1, start + 1 + stride));
    unfilterRow(chunks.data[start] ?? 0, row, above, step);
    for (let x = 0; x < width; x++) rgba.push(sample(row, x * step));
    above = row;
  }
  return { width, height, rgba };
}
