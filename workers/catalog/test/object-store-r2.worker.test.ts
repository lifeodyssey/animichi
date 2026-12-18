/**
 * R2 ObjectStore adapter branches on the worker path: paginated listing with
 * a continuation cursor, optional HTTP metadata, and key deletion.
 */
import { describe, expect, it } from "vitest";
import { r2ObjectStore } from "../src/publish/object-store";
import { textToArrayBuffer } from "../src/publish/bytes";

const UPLOADED = new Date("2026-08-14T00:00:00.000Z");
const BODY = textToArrayBuffer("[]");

function objectFor(key: string): Record<string, unknown> {
  return {
    key,
    etag: "etag-" + key,
    uploaded: UPLOADED,
    size: BODY.byteLength,
    arrayBuffer: () => Promise.resolve(BODY),
    httpMetadata: null,
  };
}

describe("r2ObjectStore adapter", () => {
  it("walks every listed page and records each object's upload time", async () => {
    const pages = [
      { objects: [objectFor("snapshots/a/data/works.json"), objectFor("snapshots/b/data/works.json")], truncated: true, cursor: "next" },
      { objects: [objectFor("snapshots/c/data/works.json")], truncated: false },
    ];
    const cursors: (string | undefined)[] = [];
    const bucket = {
      list: (opts: { prefix?: string; cursor?: string } = {}) => {
        cursors.push(opts.cursor);
        return Promise.resolve(pages.shift());
      },
    };
    const store = r2ObjectStore(bucket as unknown as R2Bucket);

    const listed = await store.list("snapshots/");

    expect(cursors).toEqual([undefined, "next"]);
    expect(listed).toEqual([
      { key: "snapshots/a/data/works.json", uploadedAt: UPLOADED.getTime() },
      { key: "snapshots/b/data/works.json", uploadedAt: UPLOADED.getTime() },
      { key: "snapshots/c/data/works.json", uploadedAt: UPLOADED.getTime() },
    ]);
  });

  it("writes optional content metadata and deletes the key through the bucket", async () => {
    const puts: { key: string; options: unknown }[] = [];
    const deleted: string[] = [];
    const bucket = {
      put: (key: string, _value: ArrayBuffer, options: unknown) => {
        puts.push({ key, options });
        return Promise.resolve(objectFor(key));
      },
      delete: (key: string) => {
        deleted.push(key);
        return Promise.resolve();
      },
    };
    const store = r2ObjectStore(bucket as unknown as R2Bucket);

    await store.put("snapshots/a/data/works.json", { body: BODY });
    await store.put("snapshots/a/manifest.json", { body: BODY, contentType: "application/json" });
    await store.delete("snapshots/a/data/works.json");

    expect(puts.map((entry) => entry.options)).toEqual([
      {},
      { httpMetadata: { contentType: "application/json" } },
    ]);
    expect(deleted).toEqual(["snapshots/a/data/works.json"]);
  });
});
