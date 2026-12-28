import { expect, it } from "vitest";
import { validRaster } from "../src/media/raster";
import { avifSequence } from "./media-fixtures";

// Repack stsz in the real two-frame sequence. The entries shrink, so move
// stco, stss and mdat together and rebase both the preview and chunk offsets.
function compact(bits: number, entries: number[], payload = avifSequence.slice(997)): DataView {
  const delta = entries.length - 8;
  const bytes = new Uint8Array([...avifSequence.slice(0, 941), ...entries, ...avifSequence.slice(949, 997), ...payload]);
  const file = new DataView(bytes.buffer);
  for (const start of [279, 407, 563, 648, 712, 921]) file.setUint32(start, file.getUint32(start) + delta);
  bytes.set(new TextEncoder().encode("stz2"), 925);
  bytes[936] = bits;
  file.setUint32(125, 997 + delta);
  file.setUint32(965 + delta, 997 + delta);
  file.setUint32(989 + delta, 8 + payload.length);
  return file;
}

// The original 41/62 byte frames cannot fit four bits. Use two independent
// 14-byte 16x16 gray keyframes encoded offline with lossless libaom.
function fourBit(): DataView {
  const frame = [0x0a, 5, 0x38, 12, 255, 192, 36, 0x32, 5, 16, 0, 0, 38, 186];
  const file = compact(4, [0xee], new Uint8Array([...frame, ...frame]));
  file.setUint32(129, frame.length);
  file.setUint32(966, 0x66726565); // stss -> free, all samples are sync samples
  for (const field of [249, 251, 253, 846, 848, 850]) file.setUint16(field, 2); // unspecified CICP
  return file;
}

const sequences = [
  { bits: 4, file: fourBit(), mdat: 982 },
  { bits: 8, file: compact(8, [41, 62]), mdat: 983 },
  { bits: 16, file: compact(16, [0, 41, 0, 62]), mdat: 985 },
];

it.each(sequences)("accepts both decoded frames with $bits-bit sample sizes", ({ file }) => {
  expect(validRaster(file, "image/avif", "h160")).toBe(true);
});

it.each(sequences)("rejects a short second $bits-bit sample even when mdat fits", ({ file, mdat }) => {
  const truncated = new DataView(file.buffer.slice(0, -1));
  truncated.setUint32(mdat, truncated.byteLength - mdat);
  expect(validRaster(truncated, "image/avif", "h160")).toBe(false);
  truncated.setUint32(mdat, 0);
  expect(validRaster(truncated, "image/avif", "h160")).toBe(false);
});

it.each([
  { bits: 12, entries: [0x02, 0x90, 0x3e], defect: "invalid field size" },
  { bits: 4, entries: [], defect: "missing pair" },
  { bits: 4, entries: [0xe0], defect: "zero second size" },
  { bits: 4, entries: [0xee, 0], defect: "trailing pair" },
  { bits: 8, entries: [41], defect: "missing byte" },
  { bits: 8, entries: [41, 62, 0], defect: "trailing byte" },
  { bits: 16, entries: [0, 41, 0], defect: "short word" },
  { bits: 16, entries: [0, 41, 1, 62], defect: "high byte past EOF" },
])("rejects stz2 with $defect", ({ bits, entries }) => {
  expect(validRaster(compact(bits, entries), "image/avif", "h160")).toBe(false);
});

it.each([
  { offset: 929, defect: "version" },
  { offset: 932, defect: "flags" },
  { offset: 933, defect: "first reserved byte" },
  { offset: 935, defect: "last reserved byte" },
])("rejects a nonzero $defect", ({ offset }) => {
  const file = compact(8, [41, 62]);
  file.setUint8(offset, 1);
  expect(validRaster(file, "image/avif", "h160")).toBe(false);
});

it("rejects simultaneous stsz and stz2 even when each table fits separately", () => {
  const file = compact(8, [41, 62]);
  file.setUint32(967, 0x7374737a); // reuse the 20-byte stss box for constant-size stsz
  file.setUint32(975, 41);
  file.setUint32(979, 2);
  expect(validRaster(file, "image/avif", "h160")).toBe(false);
});

it("reads the last odd size from the high nibble and checks the unused low nibble", () => {
  const file = compact(4, [0x12, 0x30]);
  file.setUint32(913, 3);
  file.setUint32(937, 3);
  file.setUint32(959, file.byteLength - 6);
  expect(validRaster(file, "image/avif", "h160")).toBe(true);
  file.setUint8(942, 0x31);
  expect(validRaster(file, "image/avif", "h160")).toBe(false);
  file.setUint8(942, 0x40);
  expect(validRaster(file, "image/avif", "h160")).toBe(false);
});

it("consumes high then low nibbles across separate co64 chunks", () => {
  const file = compact(4, [0x5a]);
  file.setUint32(913, 1);
  file.setUint32(942, 32);
  file.setUint32(946, 0x636f3634); // co64
  file.setUint32(954, 2);
  file.setBigUint64(958, BigInt(file.byteLength - 5));
  file.setBigUint64(966, 990n);
  file.setUint32(974, 8);
  file.setUint32(978, 0x66726565); // free
  expect(validRaster(file, "image/avif", "h160")).toBe(true);
  file.setBigUint64(966, BigInt(file.byteLength - 9));
  expect(validRaster(file, "image/avif", "h160")).toBe(false);
});
