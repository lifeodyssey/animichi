import { describe, expect, it } from "vitest";
import { ANITABI_THUMBNAIL_PLAN } from "@animichi/contract/anitabi-display";
import { serveImage, type ImageFetchLike } from "../src/media/img";
import { makeImageBucketStub, makeMediaQuery, stubOrigin } from "./media-doubles";

/**
 * Dirtied-object self-healing of `serveImage` (`src/media/img.ts`): an R2
 * object the raster allowlist refuses — one stored before the allowlist, or
 * carrying no content type of its own — is re-pulled from the origin through
 * the same upsert a first write takes, never served verbatim and never stuck
 * behind a permanent 502, plus the credential-free structured diagnostics a
 * refusal leaves.
 */

describe("serveImage R2 objects with no stored contentType and dirtied-object healing", () => {
  it("rejects an R2 object that carries no contentType instead of defaulting it into the allowlist, then heals from the origin", async () => {
    const { query, writes } = makeMediaQuery({ r2_key: "points/p-noct", tombstoned: false }, "https://image.anitabi.cn/healed.jpg");
    const { bucket, store } = makeImageBucketStub();
    // A legacy object with NO content type of its own: the pre-fix fallback
    // would have served it as image/jpeg; the allowlist must refuse it.
    store.set("points/p-noct", { body: new Uint8Array([9, 9]).buffer, contentType: undefined as unknown as string });
    const res = await serveImage({ query, bucket, fetchImpl: stubOrigin(200, "image/png") }, "p-noct", ANITABI_THUMBNAIL_PLAN);
    // The same request heals the entry: the pull re-fetches, overwrites the
    // dirtied object and upserts the row, and the answer is the fresh bytes.
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(store.get("points/p-noct")?.contentType).toBe("image/png");
    expect(writes.length).toBeGreaterThanOrEqual(1);
  });

  it("answers 502 when the healing pull fails, leaving no half-written row", async () => {
    const { query, writes } = makeMediaQuery({ r2_key: "points/p-svgheal", tombstoned: false }, "https://image.anitabi.cn/broken.jpg");
    const { bucket, store } = makeImageBucketStub();
    store.set("points/p-svgheal", { body: new Uint8Array([1]).buffer, contentType: "image/svg+xml" });
    const res = await serveImage({ query, bucket, fetchImpl: stubOrigin(200, "text/html") }, "p-svgheal", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(502);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(writes).toHaveLength(0);
    // Nothing healed, nothing destroyed: the dirtied object is still what it
    // was, so the next request retries the same heal instead of diverging.
    expect(store.get("points/p-svgheal")?.contentType).toBe("image/svg+xml");
  });

  it("tombstones through the healing path when the origin is gone", async () => {
    const { query, writes } = makeMediaQuery({ r2_key: "points/p-goneheal", tombstoned: false }, "https://image.anitabi.cn/gone.jpg");
    const { bucket, store } = makeImageBucketStub();
    store.set("points/p-goneheal", { body: new Uint8Array([1]).buffer, contentType: "application/octet-stream" });
    const res = await serveImage({ query, bucket, fetchImpl: stubOrigin(404, "text/html") }, "p-goneheal", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(404);
    expect(writes.length).toBeGreaterThanOrEqual(1);
  });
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
        { query: first.query, bucket: firstStore.bucket, fetchImpl: stubOrigin(200, "image/svg+xml") },
        "p-log-origin", ANITABI_THUMBNAIL_PLAN);
      const second = makeMediaQuery({ r2_key: "points/p-log-r2", tombstoned: false }, "https://image.anitabi.cn/x.jpg?token=secret-token");
      const secondStore = makeImageBucketStub();
      secondStore.store.set("points/p-log-r2", { body: new Uint8Array([1]).buffer, contentType: "image/svg+xml" });
      await serveImage(
        { query: second.query, bucket: secondStore.bucket, fetchImpl: stubOrigin(200, "image/png") },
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

describe("serveImage persisted r2_key ownership", () => {
  it("reads the object at the row's persisted key even when it is not the canonical points/<id> key", async () => {
    const { query } = makeMediaQuery({ r2_key: "legacy/photo-key", tombstoned: false }, null);
    const { bucket, store } = makeImageBucketStub();
    // A migrated row names a key of its own shape; the object exists only there.
    store.set("legacy/photo-key", { body: new Uint8Array([5, 6]).buffer, contentType: "image/webp" });
    const res = await serveImage({ query, bucket, fetchImpl: stubOrigin(500, null) }, "p-legacy", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/webp");
    expect(await res.arrayBuffer()).toEqual(new Uint8Array([5, 6]).buffer);
  });

  it("heals a dirtied object back onto the row's persisted key, keeping row and object consistent", async () => {
    const { query, writes } = makeMediaQuery({ r2_key: "legacy/photo-key", tombstoned: false }, "https://image.anitabi.cn/healed.jpg");
    const { bucket, store } = makeImageBucketStub();
    store.set("legacy/photo-key", { body: new Uint8Array([1]).buffer, contentType: "image/svg+xml" });
    const res = await serveImage({ query, bucket, fetchImpl: stubOrigin(200, "image/png") }, "p-legacyheal", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(200);
    expect(store.get("legacy/photo-key")?.contentType).toBe("image/png");
    expect(store.has("points/p-legacyheal")).toBe(false);
    expect(writes.length).toBeGreaterThanOrEqual(1);
  });
});

describe("serveImage body-read failure cleanup", () => {
  it("cancels the upstream body when reading an allowed-type 200 body fails mid-read", async () => {
    let cancelCount = 0;
    const failingBody = { cancel: () => { cancelCount += 1; return Promise.resolve(); } };
    const bytes = new Uint8Array([1, 2, 3]);
    const readFailure: ImageFetchLike = () => Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
      body: failingBody,
      arrayBuffer: () => {
        void bytes;
        return Promise.reject(new Error("body failed after headers"));
      },
    });
    const { query, writes } = makeMediaQuery(null, "https://image.anitabi.cn/truncated.jpg");
    const { bucket, store } = makeImageBucketStub();
    const res = await serveImage({ query, bucket, fetchImpl: readFailure }, "p-trunc", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(502);
    expect(cancelCount).toBeGreaterThan(0);
    expect(store.size).toBe(0);
    expect(writes).toHaveLength(0);
  });
});
