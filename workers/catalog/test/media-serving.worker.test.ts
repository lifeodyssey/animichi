import { expect, it, vi } from "vitest";
import { serveImage } from "../src/media/img";
import { makeImageBucketStub, makeMediaQuery, stubOrigin } from "./media-doubles";
import { expectPlaceholder, imageKey, photos, relay, signingKey } from "./media-fixtures";

function scenario() {
  return { ...makeMediaQuery(null, "/ok.jpg"), ...makeImageBucketStub(), signingKey };
}

const key = imageKey("p", "/ok.jpg");

it.each([
  ["image/svg+xml", photos.png], ["text/html; charset=utf-8", photos.png], [null, photos.png],
  ["image/png", new TextEncoder().encode("<svg/>")], ["image/png", photos.jpeg],
  ["image/png", photos.png.slice(0, -1)], ["image/jpeg", photos.jpeg.slice(0, -2)],
  ["image/gif", photos.gif.slice(0, -1)], ["image/webp", photos.webp.slice(0, -1)],
  ["image/avif", photos.avif.slice(0, -1)], ["image/jpeg", new Uint8Array([255,216,255,217])],
  ["image/png", new Uint8Array([...photos.png, 0])],
] as const)("refuses malformed %s from Fly, no object or row", async (mime, bytes) => {
  const deps = scenario();
  const res = await serveImage({ ...deps, fetchImpl: stubOrigin(200, mime, bytes.slice()) }, "p", "h160");
  await expectPlaceholder(res);
  expect(deps.images()).toEqual([]);
  expect(deps.writes).toHaveLength(0);
});

it.each([
  ["image/jpeg; charset=binary", "image/jpeg", photos.jpeg],
  ["IMAGE/PNG", "image/png", photos.png],
  ["image/webp", "image/webp", photos.webp],
  ["image/webp", "image/webp", photos.lossless],
  ["image/webp", "image/webp", photos.alpha],
  ["image/gif", "image/gif", photos.gif],
  ["image/avif", "image/avif", photos.avif],
] as const)("serves and caches normalized %s split at every byte", async (raw, normalized, bytes) => {
  const deps = scenario();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    },
  });
  const res = await serveImage({ ...deps, fetchImpl: stubOrigin(200, raw, stream) }, "p", "h160");
  expect(deps.store.get(key)?.contentType).toBe(normalized);
  const hit = await serveImage({ ...deps, fetchImpl: stubOrigin(500, null) }, "p", "h160");
  for (const served of [res, hit]) {
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe(normalized);
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(served.headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(bytes);
  }
});

it.each([206, 302, 500, 503])("cancels %i even when cancel rejects, with no permanent negative", async (status) => {
  const deps = scenario();
  const cancel = vi.fn(() => Promise.reject(new Error("closed")));
  const fetchImpl = stubOrigin(status, "image/jpeg", new ReadableStream({ cancel }));
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(deps.images()).toEqual([]);
  expect(deps.writes).toEqual([]);
  const retry = await serveImage({ ...deps, fetchImpl: stubOrigin(200, "image/png") }, "p", "h160");
  expect(new Uint8Array(await retry.arrayBuffer())).toEqual(photos.png);
});

it.each([404, 410])("cancels a relayed %i and records the negative", async (status) => {
  const deps = scenario();
  const cancel = vi.fn();
  const fetchImpl = stubOrigin(status, "text/html", new ReadableStream({ cancel }));
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(deps.images()).toHaveLength(0);
  expect(deps.writes).toHaveLength(1);
});

it.each([404, 410, 200])("never treats an unmarked %i as upstream", async (status) => {
  const deps = scenario();
  const fetchImpl = () => Promise.resolve(new Response(photos.png, { status, headers: { "content-type": "image/png" } }));
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(deps.images()).toEqual([]);
  expect(deps.writes).toEqual([]);
});

it.each<Record<string, string>>([{}, { "content-length": "1" }, { "content-length": "2097153" }])("cancels an oversize stream with %j", async (extra) => {
  const deps = scenario();
  const cancel = vi.fn();
  const headers = new Headers({ ...relay, ...extra });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(2 * 1024 * 1024));
      controller.enqueue(new Uint8Array([1]));
    }, cancel,
  });
  const fetchImpl = () => Promise.resolve(new Response(body, { headers }));
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(deps.images()).toEqual([]);
  expect(deps.writes).toEqual([]);
});

it.each([
  { sample: photos.lossless, offset: 24, value: 0xf0, defect: "unsupported lossless bitstream version" },
  { sample: photos.alpha, offset: 27, value: 5, defect: "frame height contradicts the canvas" },
  { sample: photos.webp, offset: 20, value: 1, defect: "interframe instead of a key frame" },
])("rejects inconsistent WebP framing ($defect)", async ({ sample, offset, value }) => {
  const deps = scenario();
  const bytes = sample.slice();
  bytes[offset] = value;
  const fetchImpl = stubOrigin(200, "image/webp", bytes);
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(deps.images()).toEqual([]);
});

it.each([16, 20])("rejects an excessive PNG dimension at offset %i", async (offset) => {
  const bytes = photos.png.slice();
  new DataView(bytes.buffer).setUint32(offset, 65535);
  const deps = scenario();
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl: stubOrigin(200, "image/png", bytes) }, "p", "h160"));
  expect(deps.images()).toEqual([]);
});

it("refuses a complete image with a false length", async () => {
  const deps = scenario();
  const headers = { ...relay, "content-length": String(photos.png.length + 1) };
  const fetchImpl = () => Promise.resolve(new Response(photos.png, { headers }));
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(deps.images()).toEqual([]);
});

it("never pulls without a signing key or a stored image", async () => {
  const fetchImpl = vi.fn(stubOrigin(200, "image/png"));
  await expectPlaceholder(await serveImage({ ...scenario(), signingKey: undefined, fetchImpl }, "p", "h160"));
  await expectPlaceholder(await serveImage({ ...scenario(), ...makeMediaQuery(null, null), fetchImpl }, "p", "h160"));
  expect(fetchImpl).not.toHaveBeenCalled();
});

it.each([
  ["image/jpeg", photos.jpeg, 145], ["image/gif", photos.gif, 9],
  ["image/webp", photos.webp, 29], ["image/avif", photos.avif, 200],
] as const)("refuses an oversized %s height on R2 and Fly", async (mime, photo, offset) => {
  const deps = scenario();
  const bytes = photo.slice();
  bytes[offset] = 63;
  deps.store.set(key, { body: bytes.buffer, contentType: mime });
  const fetchImpl = vi.fn(stubOrigin(200, mime, bytes));
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(deps.writes).toHaveLength(0);
});
