import { expect, it } from "vitest";
import { validRaster } from "../src/media/raster";
import { photos } from "./media-fixtures";

// Two 16x16 solid frames (red then blue), encoded offline with img2webp
// and avifenc. Keep the real frame payloads and AVIF track metadata.
const webp = Uint8Array.from(atob(
  "UklGRoQAAABXRUJQVlA4WAoAAAACAAAADwAADwAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAA8AAA8AAGQAAAJWUDhM" +
  "DwAAAC8PwAMABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAA8AAA8AAGQAAABWUDhMDwAAAC8PwAMABxDR//4HIqL/AQA=",
), (c) => c.charCodeAt(0));
const avif = Uint8Array.from(atob(
  "AAAALGZ0eXBhdmlzAAAAAGF2aWZhdmlzbXNmMWlzbzhtaWYxbWlhZk1BMUEAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAA" +
  "cGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAPlAAAAKQAAAChpaW5mAAAA" +
  "AAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAEAAAABAAAAAQcGl4" +
  "aQAAAAADCAgIAAAADGF2MUOBIAAAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAACxm1vb3YA" +
  "AAB4bXZoZAEAAAAAAAAA51fZSwAAAADnV9lLAAAAHv//////////AAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAA" +
  "AQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAJGdHJhawAAAGh0a2hkAQAAAQAAAADn" +
  "V9lLAAAAAOdX2UsAAAABAAAAAP//////////AAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAA" +
  "AAAAQAAAAAAQAAAAEAAAAAAALGVkdHMAAAAkZWxzdAEAAAEAAAABAAAAAAAAAAIAAAAAAAAAAAABAAAAAAGqbWRpYQAAACxt" +
  "ZGhkAQAAAAAAAADnV9lLAAAAAOdX2UsAAAAeAAAAAAAAAAJVxAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAA" +
  "AAABVW1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAARVzdGJs" +
  "AAAAlXN0c2QAAAAAAAAAAQAAAIVhdjAxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABCkFPTSBD" +
  "b2RpbmcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAADGF2MUOBIAAAAAAAE2NvbHJuY2x4AAEADQAGgAAAABBjY3N0AAAA" +
  "AHwAAAAAAAAYc3R0cwAAAAAAAAABAAAAAgAAAAEAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAIAAAABAAAAHHN0c3oAAAAAAAAA" +
  "AAAAAAIAAAApAAAAPgAAABRzdGNvAAAAAAAAAAEAAAPlAAAAFHN0c3MAAAAAAAAAAQAAAAEAAABvbWRhdBIACgwgAAABn/m1" +
  "8kBDQaQyFxAAqgAggggkEEg5UJ82XrDPzEqslZnAEgAyOjADgID9+HqoAOOOOJBAKAACEpyIwNx1hs+4HiMF5//HhMnix2OM" +
  "9n8goTgdedXYvswdGMQpsBmHfho=",
), (c) => c.charCodeAt(0));

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

it.each([
  { mime: "image/png", bytes: photos.png },
  { mime: "image/gif", bytes: photos.gif },
])("reads $mime at the slice offset and respects its end", ({ mime, bytes }) => {
  const padded = new Uint8Array(bytes.length + 13);
  padded.set(bytes, 7);
  expect(validRaster(new DataView(padded.buffer, 7, bytes.length), mime, "h160")).toBe(true);
  expect(validRaster(new DataView(padded.buffer, 7, bytes.length - 1), mime, "h160")).toBe(false);
});

it("accepts mif1 with avif only among compatible brands", () => {
  const still = photos.avif.slice();
  still.set(new TextEncoder().encode("mif1"), 8);
  expect(validRaster(view(still), "image/avif", "h160")).toBe(true);
});

it("accepts a final top-level mdat extending to EOF", () => {
  const still = photos.avif.slice();
  view(still).setUint32(242, 0);
  expect(validRaster(view(still), "image/avif", "h160")).toBe(true);
});

it.each([
  { mime: "image/webp", bytes: webp },
  { mime: "image/avif", bytes: avif },
])("accepts a two-frame $mime but refuses truncation", ({ mime, bytes }) => {
  expect(validRaster(view(bytes), mime, "h160")).toBe(true);
  expect(validRaster(view(bytes.subarray(0, -1)), mime, "h160")).toBe(false);
});

// iloc covers just the first 41 bytes at 997. stsc maps both samples
// (41 and 62 bytes) to that one chunk, so only stbl can detect the lost tail.
it.each([
  { length: 1100, accepted: true },
  { length: 1099, accepted: false },
  { length: 1038, accepted: false },
])("checks both samples of an EOF-sized avis at $length bytes", ({ length, accepted }) => {
  const sequence = avif.slice();
  view(sequence).setUint32(989, 0);
  expect(validRaster(view(sequence.subarray(0, length)), "image/avif", "h160")).toBe(accepted);
});

it.each([
  { offset: 283, value: "free", defect: "missing movie" },
  { offset: 411, value: "free", defect: "no track" },
  { offset: 716, value: "free", defect: "missing sample table" },
  { offset: 925, value: "stz2", defect: "compact sizes" },
  { offset: 925, value: "free", defect: "no sizes" },
  { offset: 953, value: "co64", defect: "short 64-bit offsets" },
  { offset: 953, value: "free", defect: "no offsets" },
  { offset: 897, value: "free", defect: "no chunk mapping" },
])("rejects an EOF-sized sequence with $defect", ({ offset, value }) => {
  const bytes = avif.slice();
  view(bytes).setUint32(989, 0);
  bytes.set(new TextEncoder().encode(value), offset);
  expect(validRaster(view(bytes), "image/avif", "h160")).toBe(false);
});

it.each([
  { offset: 905, value: 2, defect: "missing mapping row" },
  { offset: 909, value: 2, defect: "unmapped first chunk" },
  { offset: 913, value: 0, defect: "empty chunk" },
  { offset: 913, value: 1, defect: "unmapped last sample" },
  { offset: 913, value: 3, defect: "too many samples" },
  { offset: 917, value: 0, defect: "zero description index" },
  { offset: 937, value: 3, defect: "short size table" },
  { offset: 941, value: 0, defect: "empty sample" },
  { offset: 945, value: 63, defect: "sample beyond EOF" },
  { offset: 961, value: 2, defect: "short offset table" },
  { offset: 965, value: 998, defect: "shifted chunk" },
])("rejects a sequence with $defect", ({ offset, value }) => {
  const bytes = avif.slice();
  view(bytes).setUint32(offset, value);
  expect(validRaster(view(bytes), "image/avif", "h160")).toBe(false);
});

it("supports co64 offsets and constant-size samples, rejecting an unsafe 64-bit offset", () => {
  const bytes = avif.slice();
  const fields = view(bytes);
  fields.setUint32(921, 20);
  fields.setUint32(933, 51);
  bytes.copyWithin(941, 949, 969);
  fields.setUint32(941, 24);
  bytes.set(new TextEncoder().encode("co64"), 945);
  fields.setBigUint64(957, 997n);
  fields.setUint32(965, 24);
  bytes.set(new TextEncoder().encode("free"), 969);
  expect(validRaster(fields, "image/avif", "h160")).toBe(true);
  fields.setBigUint64(957, 2n ** 63n);
  expect(validRaster(fields, "image/avif", "h160")).toBe(false);
});

it("follows stsc runs across chunks and checks the last sample of the second run", () => {
  const bytes = avif.slice();
  const fields = view(bytes);
  const rows = [
    40, 0x73747363, 0, 2, 1, 1, 1, 2, 2, 1, // stsc
    20, 0x7374737a, 0, 30, 3, // stsz
    24, 0x7374636f, 0, 2, 997, 1040, 12, 0x66726565, 0, // stco, free
  ];
  rows.forEach((value, i) => { fields.setUint32(893 + 4 * i, value); });
  expect(validRaster(fields, "image/avif", "h160")).toBe(true);
  fields.setUint32(973, 1041);
  expect(validRaster(fields, "image/avif", "h160")).toBe(false);
});

it("recognizes an avis sequence without a compatible avif brand", () => {
  const sequence = avif.slice();
  sequence.set(new TextEncoder().encode("mif1"), 16);
  expect(validRaster(view(sequence), "image/avif", "h160")).toBe(true);
});

it("cannot source an AVIF brand from minor_version or beyond ftyp", () => {
  const bytes = photos.avif.slice();
  bytes.set(new TextEncoder().encode("mif1avif"), 8);
  bytes.set(new TextEncoder().encode("mif1"), 20);
  bytes.set(new TextEncoder().encode("avif"), 250);
  expect(validRaster(view(bytes), "image/avif", "h160")).toBe(false);
});

it.each([
  { offset: 0, value: 15, defect: "short ftyp" },
  { offset: 0, value: 43, defect: "misaligned compatible brands" },
  { offset: 0, value: 2048, defect: "out-of-bounds ftyp" },
  { offset: 44, value: 0, defect: "non-final meta with size zero" },
  { offset: 189, value: 0, defect: "nested ispe with size zero" },
  { offset: 189, value: 21, defect: "invalid ispe size" },
  { offset: 193, value: 0, defect: "missing ispe" },
  { offset: 201, value: 0, defect: "zero width" },
  { offset: 205, value: 161, defect: "excessive height" },
  { offset: 989, value: 112, defect: "mdat past EOF" },
])("rejects an AVIF sequence with $defect", ({ offset, value }) => {
  const bytes = avif.slice();
  view(bytes).setUint32(offset, value);
  expect(validRaster(view(bytes), "image/avif", "h160")).toBe(false);
});

it.each([
  { offset: 20, value: 0, defect: "animation flag cleared" },
  { offset: 27, value: 160, defect: "oversized canvas" },
  { offset: 30, value: 0, defect: "missing ANIM" },
  { offset: 34, value: 5, defect: "short ANIM" },
  { offset: 48, value: 100, defect: "ANMF extending past EOF" },
  { offset: 52, value: 1, defect: "x outside canvas" },
  { offset: 55, value: 1, defect: "y outside canvas" },
  { offset: 58, value: 14, defect: "width contradicting the payload" },
  { offset: 61, value: 16, defect: "height beyond canvas" },
  { offset: 68, value: 0, defect: "missing first frame data" },
  { offset: 72, value: 22, defect: "nested chunk overrunning its frame" },
  { offset: 124, value: 0, defect: "invalid second VP8L signature" },
])("rejects animated WebP with $defect", ({ offset, value }) => {
  const bytes = webp.slice();
  bytes[offset] = value;
  expect(validRaster(view(bytes), "image/webp", "h160")).toBe(false);
});

it("refuses a top-level still payload in an animation", () => {
  const bytes = webp.slice();
  bytes.set(new TextEncoder().encode("VP8L"), 92);
  expect(validRaster(view(bytes), "image/webp", "h160")).toBe(false);
});

it("requires a complete WebP frame even with an intact canvas and ANIM", () => {
  const bytes = webp.slice(0, 44);
  view(bytes).setUint32(4, bytes.length - 8, true);
  expect(validRaster(view(bytes), "image/webp", "h160")).toBe(false);
});
