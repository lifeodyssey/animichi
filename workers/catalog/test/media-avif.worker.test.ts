import { expect, it, vi } from "vitest";
import { serveImage } from "../src/media/img";
import { validRaster } from "../src/media/raster";
import { makeImageBucketStub, makeMediaQuery, stubOrigin } from "./media-doubles";
import { expectPlaceholder, imageKey, photos, signingKey } from "./media-fixtures";

function eofStill() {
  const still = photos.avif.slice();
  new DataView(still.buffer).setUint32(242, 0);
  return still;
}

// The fixture's iloc extent starts at 250 and needs all 36 bytes.
it.each([
  { length: 286, accepted: true },
  { length: 285, accepted: false },
  { length: 251, accepted: false },
])("checks the extent of an EOF-sized still at $length bytes", ({ length, accepted }) => {
  const still = eofStill();
  expect(validRaster(new DataView(still.buffer, 0, length), "image/avif", "h160")).toBe(accepted);
});

it("never stores the truncated relay body and heals the same bytes on a cache hit", async () => {
  const deps = { ...makeMediaQuery(null, "/still.avif"), ...makeImageBucketStub(), signingKey };
  const bytes = eofStill().slice(0, 251);
  const bad = stubOrigin(200, "image/avif", bytes);
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl: bad }, "p", "h160"));
  expect(deps.images()).toEqual([]);
  expect(deps.writes).toEqual([]);
  const key = imageKey("p", "/still.avif");
  deps.store.set(key, { contentType: "image/avif", body: bytes.buffer });
  const fetchImpl = vi.fn(stubOrigin(200, "image/avif", eofStill()));
  const healed = await serveImage({ ...deps, fetchImpl }, "p", "h160");
  expect(new Uint8Array(await healed.arrayBuffer())).toEqual(eofStill());
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(deps.store.get(key)?.body).toEqual(eofStill().buffer);
});

it.each([
  { offset: 77, value: 0, defect: "missing iloc" },
  { offset: 246, value: 0, defect: "missing media data" },
  { offset: 81, value: 3, defect: "unknown version" },
  { offset: 84, value: 1, defect: "nonzero flags" },
  { offset: 85, value: 0x54, defect: "unknown offset width" },
  { offset: 85, value: 0x45, defect: "unknown length width" },
  { offset: 86, value: 0x41, defect: "reserved index bits" },
  { offset: 86, value: 0x50, defect: "unknown base width" },
  { offset: 88, value: 0, defect: "empty item table" },
  { offset: 88, value: 2, defect: "truncated item table" },
  { offset: 92, value: 1, defect: "external data reference" },
  { offset: 96, value: 251, defect: "base past last valid start" },
  { offset: 98, value: 0, defect: "empty extent table" },
  { offset: 98, value: 2, defect: "truncated extent table" },
  { offset: 102, value: 1, defect: "shifted extent" },
  { offset: 106, value: 37, defect: "excess length" },
])("refuses an iloc with $defect", ({ offset, value }) => {
  const still = eofStill();
  still[offset] = value;
  expect(validRaster(new DataView(still.buffer), "image/avif", "h160")).toBe(false);
});

it("requires a start strictly before EOF for an implicit remaining length", () => {
  const still = eofStill();
  const fields = new DataView(still.buffer);
  fields.setUint32(103, 0);
  fields.setUint32(93, 285);
  expect(validRaster(fields, "image/avif", "h160")).toBe(true);
  fields.setUint32(93, 286);
  expect(validRaster(fields, "image/avif", "h160")).toBe(false);
});

// Replace the v0 iloc and append an idat containing the original image payload.
// The outer mdat stays present so a file-relative check would miss an idat overrun.
function withLocations(fields: number[]): DataView {
  const head = photos.avif.slice(0, 81);
  const idat = [0, 0, 0, 44, 105, 100, 97, 116, ...photos.avif.slice(250)];
  const properties = photos.avif.slice(107, 242);
  const bytes = new Uint8Array([...head, ...fields, ...properties, ...idat, ...photos.avif.slice(242)]);
  const data = new DataView(bytes.buffer);
  data.setUint32(73, 8 + fields.length);
  data.setUint32(28, bytes.length - 28 - 44);
  return data;
}

const indexedItem = [
  1, 0, 0, 0, 0x44, 0x04, 0, 1, 0, 1, 0, 1, 0, 0, 0, 1,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 36,
];

it("reads a v1 indexed extent relative to the idat payload", () => {
  expect(validRaster(withLocations(indexedItem), "image/avif", "h160")).toBe(true);
  expect(validRaster(withLocations([...indexedItem.slice(0, -1), 37]), "image/avif", "h160")).toBe(false);
  expect(validRaster(withLocations([...indexedItem, 0]), "image/avif", "h160")).toBe(false);
});

it.each([
  { offset: 5, value: 3, defect: "invalid index width" },
  { offset: 10, value: 1, defect: "reserved method bits" },
  { offset: 11, value: 2, defect: "unsupported construction method" },
  { offset: 13, value: 1, defect: "external idat reference" },
])("rejects a v1 item with $defect", ({ offset, value }) => {
  const fields = indexedItem.slice();
  fields[offset] = value;
  expect(validRaster(withLocations(fields), "image/avif", "h160")).toBe(false);
});

it("refuses an idat-relative reference with no idat", () => {
  const data = withLocations(indexedItem);
  data.setUint32(data.byteLength - 84, 0);
  expect(validRaster(data, "image/avif", "h160")).toBe(false);
});

it("supports omitted extent fields and a bounded base offset", () => {
  const fields = [0, 0, 0, 0, 0, 0x40, 0, 1, 0, 1, 0, 0, 0, 0, 1, 40, 0, 1];
  expect(validRaster(withLocations(fields), "image/avif", "h160")).toBe(true);
  fields[17] = 255;
  expect(validRaster(withLocations(fields), "image/avif", "h160")).toBe(false);
});

it("checks every v2 extent and rejects unsafe 64-bit arithmetic", () => {
  const fields = [
    2, 0, 0, 0, 0x84, 0x80, 0, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 1, 0, 2,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 15,
    0, 0, 0, 0, 0, 0, 0, 14, 0, 0, 0, 21,
  ];
  expect(validRaster(withLocations(fields), "image/avif", "h160")).toBe(true);
  fields[47] = 15;
  expect(validRaster(withLocations(fields), "image/avif", "h160")).toBe(false);
  fields[47] = 14;
  fields[18] = 255;
  expect(validRaster(withLocations(fields), "image/avif", "h160")).toBe(false);
});
