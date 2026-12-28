import { describe, expect, it, vi } from "vitest";
import { ANITABI_THUMBNAIL_PLAN } from "@animichi/contract/anitabi-display";
import { serveImage, type ImageFetchLike } from "../src/media/img";
import { makeImageBucketStub, makeMediaQuery, stubOrigin } from "./media-doubles";
import { expectPlaceholder, imageKey, photos, relay, signingKey } from "./media-fixtures";

const key = imageKey("p", "/healed.jpg");

function cached(r2_key = key) {
  return { ...makeMediaQuery({ r2_key, tombstoned: false }, "/healed.jpg"), ...makeImageBucketStub(), signingKey };
}

it.each([
  [undefined, photos.png], ["image/svg+xml", new TextEncoder().encode("<svg/>")],
  ["image/png", photos.png.slice(0, -1)], ["image/png", photos.gif],
  ["image/png", new TextEncoder().encode("<html>")], ["image/png", new Uint8Array(2 * 1024 * 1024 + 1)],
] as const)("heals corrupt R2 bytes labelled %s once, in place", async (contentType, bytes) => {
  const deps = cached();
  deps.store.set(key, { body: bytes.slice().buffer, contentType });
  const fetchImpl = vi.fn(stubOrigin(200, "image/png"));
  for (let read = 0; read < 2; read += 1) {
    const res = await serveImage({ ...deps, fetchImpl }, "p", "h160");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(photos.png);
  }
  expect(deps.store.get(key)?.contentType).toBe("image/png");
  expect(deps.writes).toHaveLength(1);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it.each([200, 500])("failed healing pull (%i HTML) cannot serve SVG or write a row", async (status) => {
  const deps = cached();
  deps.store.set(key, { body: photos.png.buffer, contentType: "image/svg+xml" });
  const fetchImpl = vi.fn(stubOrigin(status, "text/html"));
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(deps.writes).toHaveLength(0);
  expect(deps.store.get(key)?.contentType).toBe("image/svg+xml");
});

it("records a negative when the healing pull returns upstream 404", async () => {
  const deps = cached();
  deps.store.set(key, { body: photos.png.buffer, contentType: "application/octet-stream" });
  const fetchImpl = stubOrigin(404, "text/html");
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(deps.writes).toHaveLength(1);
});

it.each(["legacy/photo-key", "points/p"])("ignores %s and only writes the v2 object", async (legacy) => {
  const deps = cached(legacy);
  deps.store.set(legacy, { body: photos.webp.buffer, contentType: "image/webp" });
  const fetchImpl = stubOrigin(200, "image/png");
  const res = await serveImage({ ...deps, fetchImpl }, "p", "h160");
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("image/png");
  expect(await res.arrayBuffer()).toEqual(photos.png.buffer);
  expect(deps.store.get(legacy)?.contentType).toBe("image/webp");
  expect(deps.store.get(key)?.contentType).toBe("image/png");
  expect(deps.writes).toHaveLength(1);
});

it("never reads a cached object or pulls for a disabled point", async () => {
  const deps = { ...cached(), ...makeMediaQuery({ r2_key: key, tombstoned: true }, "/healed.jpg") };
  deps.store.set(key, { body: photos.png.buffer, contentType: "image/png" });
  const fetchImpl = vi.fn(stubOrigin(200, "image/png"));
  const read = vi.spyOn(deps.bucket, "get");
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(deps.writes).toHaveLength(0);
});

it("cancels a broken reader, then retries cleanly", async () => {
  const deps = cached();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(photos.png.slice(0, 6)); },
    pull(controller) { controller.error(new Error("disconnected")); },
  });
  const reader = stream.getReader();
  const cancel = vi.spyOn(reader, "cancel");
  const broken = { getReader: () => reader } as unknown as ReadableStream<Uint8Array>;
  const fetchImpl: ImageFetchLike = () => Promise.resolve({ status: 200, body: broken, headers: new Headers(relay) });
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(stream.locked).toBe(false);
  expect(deps.images()).toHaveLength(0);
  expect(deps.writes).toHaveLength(0);
  const retry = await serveImage({ ...deps, fetchImpl: stubOrigin(200, "image/png") }, "p", "h160");
  expect(new Uint8Array(await retry.arrayBuffer())).toEqual(photos.png);
});

describe("serveImage security diagnostics", () => {
  it("logs a structured credential-free diagnostic for a refused origin photo and a refused R2 object", async () => {
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (msg: unknown) => { warnings.push(String(msg)); };
    try {
      const first = makeMediaQuery(null, "https://image.anitabi.cn/probe.svg?token=secret-token");
      const firstStore = makeImageBucketStub();
      await serveImage(
        { signingKey, query: first.query, bucket: firstStore.bucket, fetchImpl: stubOrigin(200, "image/svg+xml") },
        "p-log-origin", ANITABI_THUMBNAIL_PLAN);
      const second = makeMediaQuery({ r2_key: "points/p-log-r2", tombstoned: false }, "https://image.anitabi.cn/x.jpg?token=secret-token");
      const secondStore = makeImageBucketStub();
      secondStore.store.set(imageKey("p-log-r2", "https://image.anitabi.cn/x.jpg?token=secret-token"), { body: new Uint8Array([1]).buffer, contentType: "image/svg+xml" });
      await serveImage(
        { signingKey, query: second.query, bucket: secondStore.bucket, fetchImpl: stubOrigin(200, "image/png") },
        "p-log-r2", ANITABI_THUMBNAIL_PLAN);
    } finally {
      console.warn = originalWarn;
    }
    const events = warnings.map((line) => JSON.parse(line) as Record<string, unknown>);
    assertLogHas(events, "media_origin_photo_refused", "p-log-origin");
    assertLogHas(events, "media_r2_object_refused", "p-log-r2");
    for (const line of warnings) {
      expect(line.includes("secret-token")).toBe(false);
      expect(line.includes("anitabi.cn")).toBe(false);
    }
  });
});

function assertLogHas(events: Record<string, unknown>[], event: string, pointId: string): void {
  const hit = events.find((entry) => entry.event === event && entry.point_id === pointId);
  expect(hit, `expected a ${event} log for ${pointId}`).toBeTruthy();
}
