import { inflateSync } from "node:zlib";

/**
 * The pixels of a PNG, decoded with nothing but zlib: enough to tell real
 * artwork from a flat placeholder. Handles what an exported card is — 8-bit
 * truecolour (RGB or RGBA), greyscale or palette, not interlaced — and throws
 * on anything else rather than guess.
 */
export interface PngPixels {
  readonly width: number;
  readonly height: number;
  /** One `[r, g, b]` per pixel, row by row. */
  readonly rgb: readonly (readonly [number, number, number])[];
}

const SIGNATURE_BYTES = 8;
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 6: 4 };

interface Chunks { readonly header: Buffer; readonly palette: Buffer | undefined; readonly data: Buffer }

function readChunks(png: Buffer): Chunks {
  const data: Buffer[] = [];
  let header: Buffer = Buffer.alloc(0), palette: Buffer | undefined, at = SIGNATURE_BYTES;
  while (at < png.length) {
    const length = png.readUInt32BE(at), type = png.toString("latin1", at + 4, at + 8), body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") header = body;
    if (type === "PLTE") palette = body;
    if (type === "IDAT") data.push(body);
    at += length + 12;
  }
  return { header, palette, data: inflateSync(Buffer.concat(data)) };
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

type Rgb = [number, number, number];
type Sampler = (bytes: Buffer, at: number) => Rgb;

const sampleAt: Sampler = (bytes, at) => [bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0];

/** How one pixel's bytes become a colour, by PNG colour type. */
function samplerFor(colourType: number, palette: Buffer | undefined): Sampler {
  if (colourType === 0) return (row, at) => { const grey = row[at] ?? 0; return [grey, grey, grey]; };
  if (colourType === 3) return (row, at) => sampleAt(palette ?? Buffer.alloc(0), (row[at] ?? 0) * 3);
  return sampleAt;
}

export function decodePng(png: Buffer): PngPixels {
  const { header, palette, data } = readChunks(png);
  const width = header.readUInt32BE(0), height = header.readUInt32BE(4), depth = header[8], colourType = header[9] ?? -1, interlace = header[12];
  const step = CHANNELS[colourType];
  if (depth !== 8 || step === undefined || interlace !== 0) throw new Error(`Unsupported PNG: depth ${String(depth)}, colour type ${String(colourType)}, interlace ${String(interlace)}`);
  const stride = width * step, sample = samplerFor(colourType, palette), rgb: Rgb[] = [];
  let above = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1), row = Buffer.from(data.subarray(start + 1, start + 1 + stride));
    unfilterRow(data[start] ?? 0, row, above, step);
    for (let x = 0; x < width; x++) rgb.push(sample(row, x * step));
    above = row;
  }
  return { width, height, rgb };
}
