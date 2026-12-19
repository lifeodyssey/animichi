import { describe, expect, it } from "vitest";
import { ANITABI_THUMBNAIL_PLAN } from "@animichi/contract/anitabi-display";
import { catalogClient, type CatalogPrisma } from "../src/db/prisma";
import { serveImage, type ImageFetchLike } from "../src/media/img";
import { makeImageBucketStub } from "./media-doubles";

/**
 * Security boundary of `serveImage` (`src/media/img.ts`): raster Content-Type
 * allowlist on origin pulls and cached R2 reads, plus `X-Content-Type-Options:
 * nosniff` and `Content-Security-Policy: sandbox` on every served image.
 */

const sql = catalogClient().sql;

/** Minimal CatalogPrisma fake answering the three queries `serveImage` issues. */
function makeMediaQuery(
  asset: { r2_key: string | null; tombstoned: boolean } | null,
  pointImage: string | null,
): { query: CatalogPrisma; writes: number[] } {
  const writes: number[] = [];
  let selectCount = 0;
  const executor = {
    query: (plan: { ast: { kind: string } }) => {
      if (plan.ast.kind !== "select") {
        writes.push(1);
        return Promise.resolve([]);
      }
      selectCount += 1;
      if (selectCount === 1) return Promise.resolve(asset ? [asset] : []);
      return Promise.resolve(pointImage ? [{ image: pointImage }] : []);
    },
  };
  return { query: { builder: sql, executor } as unknown as CatalogPrisma, writes };
}

function stubOrigin(
  status: number,
  contentType: string | null,
  body?: { cancel(): Promise<unknown> },
): ImageFetchLike {
  const bytes = new Uint8Array([1, 2, 3]);
  return () => Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? contentType : null) },
    body,
    arrayBuffer: () => Promise.resolve(bytes.buffer.slice(0)),
  });
}

describe("serveImage raster Content-Type allowlist and security headers", () => {
  it.each([
    { label: "image/svg+xml", contentType: "image/svg+xml" },
    { label: "text/html", contentType: "text/html; charset=utf-8" },
    { label: "missing Content-Type", contentType: null },
  ])("rejects origin 200 with $label as 502 and stores nothing", async ({ contentType }) => {
    const { query, writes } = makeMediaQuery(null, "https://image.anitabi.cn/probe.svg");
    const { bucket, store } = makeImageBucketStub();
    const res = await serveImage({ query, bucket, fetchImpl: stubOrigin(200, contentType) }, "p-bad", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(502);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(store.size).toBe(0);
    expect(writes).toHaveLength(0);
  });

  it.each([
    { raw: "image/jpeg; charset=binary", normalized: "image/jpeg" },
    { raw: "IMAGE/PNG", normalized: "image/png" },
    { raw: "image/webp", normalized: "image/webp" },
    { raw: "image/gif", normalized: "image/gif" },
    { raw: "image/avif", normalized: "image/avif" },
  ])("serves and stores valid raster $raw as $normalized with nosniff and CSP sandbox", async ({ raw, normalized }) => {
    const { query } = makeMediaQuery(null, "https://image.anitabi.cn/ok.jpg");
    const { bucket, store } = makeImageBucketStub();
    const res = await serveImage({ query, bucket, fetchImpl: stubOrigin(200, raw) }, "p-ok", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe(normalized);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(store.get("points/p-ok")?.contentType).toBe(normalized);
  });
});

describe("serveImage cached R2 validation and upstream status handling", () => {
  it("attaches nosniff and CSP sandbox when serving a valid cached R2 object", async () => {
    const { query } = makeMediaQuery({ r2_key: "points/p-r2", tombstoned: false }, null);
    const { bucket, store } = makeImageBucketStub();
    store.set("points/p-r2", { body: new Uint8Array([7, 8]).buffer, contentType: "image/webp; charset=binary" });
    const res = await serveImage({ query, bucket, fetchImpl: stubOrigin(500, null) }, "p-r2", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/webp");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toBe("sandbox");
  });

  it("rejects a cached R2 object whose stored contentType is disallowed", async () => {
    const { query } = makeMediaQuery({ r2_key: "points/p-svg", tombstoned: false }, null);
    const { bucket, store } = makeImageBucketStub();
    store.set("points/p-svg", { body: new Uint8Array([1]).buffer, contentType: "image/svg+xml" });
    const res = await serveImage({ query, bucket, fetchImpl: stubOrigin(500, null) }, "p-svg", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(502);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("tombstones and cancels the body when origin responds 404", async () => {
    let cancelled = false;
    const body = { cancel: () => { cancelled = true; return Promise.resolve(); } };
    const { query, writes } = makeMediaQuery(null, "https://image.anitabi.cn/missing.jpg");
    const { bucket, store } = makeImageBucketStub();
    const res = await serveImage({ query, bucket, fetchImpl: stubOrigin(404, "text/html", body) }, "p-404", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(404);
    expect(cancelled).toBe(true);
    expect(store.size).toBe(0);
    expect(writes).toHaveLength(1);
  });

  it("rejects non-2xx origin responses with 502 and swallows body cancel failures", async () => {
    let cancelled = false;
    const body = { cancel: () => { cancelled = true; return Promise.reject(new Error("closed")); } };
    const { query, writes } = makeMediaQuery(null, "https://image.anitabi.cn/redirect.jpg");
    const { bucket, store } = makeImageBucketStub();
    const res = await serveImage({ query, bucket, fetchImpl: stubOrigin(302, "image/jpeg", body) }, "p-302", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(502);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(cancelled).toBe(true);
    expect(store.size).toBe(0);
    expect(writes).toHaveLength(0);
  });
});
