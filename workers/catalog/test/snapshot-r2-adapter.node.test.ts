/**
 * R2 adapter + online retention end-to-end suite (issue #1012, AC6).
 *
 * Closes the "R2 half": r2ObjectStore is instantiated against a REAL R2 bucket
 * (Miniflare's in-memory R2 implementation) — the same adapter the composition
 * root wires to SNAPSHOT_BUCKET. The N/N-1 retention contract is verified end
 * to end: publish twice, add an aged abandoned snapshot, then gcSnapshots(keep=2)
 * retains exactly the live pointer + the N and N-1 prefixes and sweeps the
 * abandoned one; the compare-and-set surface (getWithEtag etag facts,
 * putIfMatch following the real `R2Bucket.put(..., { onlyIf })` contract) is
 * verified directly against that bucket. The only real resource is that
 * in-process bucket — no database, hence the plain Node pool rather than the
 * container lane.
 */
import { afterEach, describe, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import type { CatalogPrisma } from "../src/db/prisma";
import { r2ObjectStore, type ObjectStore } from "../src/publish/object-store";
import { publishSnapshot } from "../src/publish/snapshot";
import { gcSnapshots, GC_UNREFERENCED_GRACE_MS } from "../src/publish/snapshot-gc";
import { readPointer, POINTER_KEY } from "../src/publish/pointer";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { placeholderRequestCf } from "./placeholder-request-cf";
import { textToArrayBuffer } from "../src/publish/bytes";

let mf: Miniflare | undefined;

afterEach(async () => {
  await mf?.dispose();
  mf = undefined;
});

/** Open a real Miniflare R2 bucket and wrap it in the production adapter. */
async function openStore(): Promise<ObjectStore> {
  mf = new Miniflare({
    modules: true,
    script: "export default { async fetch() { return new Response('ok'); } }",
    r2Buckets: ["SNAPSHOT_BUCKET"],
    ...placeholderRequestCf,
  });
  const bucket = await mf.getR2Bucket("SNAPSHOT_BUCKET");
  return r2ObjectStore(bucket as unknown as R2Bucket);
}

/** A nowMs safely beyond the grace window for objects the fixture just staged. */
function agedNowMs(): number {
  return Date.now() + GC_UNREFERENCED_GRACE_MS + 60_000;
}

async function storeKeys(store: ObjectStore): Promise<string[]> {
  return [...(await store.list(""))].map((entry) => entry.key).sort();
}

describe("r2ObjectStore retention end-to-end (AC6/AC4)", () => {
  it("publishes N/N-1 and gcSnapshots retains the live pointer and both snapshots", async () => {
    const store = await openStore();
    const query: CatalogPrisma = fakeTableRows({ bangumi: [{ id: "w1" }] });
    const first = await publishSnapshot({ query, store }, { sourceRunId: "daily-1", createdAt: "2026-08-14T00:00:00Z" });
    const second = await publishSnapshot({ query, store }, { sourceRunId: "daily-2", createdAt: "2026-08-15T00:00:00Z" });
    if (first.status !== "published" || second.status !== "published") throw new Error("test fixture publish did not activate");
    const firstId = first.snapshot.snapshotId;
    const secondId = second.snapshot.snapshotId;
    // An abandoned snapshot that no pointer references must be swept once aged.
    await store.put("snapshots/snap-orphan/data/works.json", { body: textToArrayBuffer("[]"), contentType: "application/json" });

    const result = await gcSnapshots(store, 2, agedNowMs());

    expect(result.retained).toContain(firstId);
    expect(result.retained).toContain(secondId);
    const keys = await storeKeys(store);
    expect(keys).toContain(POINTER_KEY);
    expect(keys.some((k) => k.startsWith(`snapshots/${firstId}/`))).toBe(true);
    expect(keys.some((k) => k.startsWith(`snapshots/${secondId}/`))).toBe(true);
    expect(keys.some((k) => k.includes("snap-orphan"))).toBe(false);
    expect((await readPointer(store)).current).toBe(secondId);
  });

  it("publishes durable snapshot objects through the R2 adapter (read them back)", async () => {
    const store = await openStore();
    const query: CatalogPrisma = fakeTableRows({ aliases: [{ bangumiId: "w1", alias: "x" }] });
    const result = await publishSnapshot({ query, store }, { sourceRunId: "daily-1", createdAt: "2026-08-14T00:00:00Z" });
    expect(result.status).toBe("published");
    if (result.status !== "published") throw new Error("test fixture publish did not activate");
    const entry = await store.get(`snapshots/${result.snapshot.snapshotId}/manifest.json`);
    expect(entry).not.toBeNull();
  });
});

describe("r2ObjectStore compare-and-set surface (AC7 pointer atomicity)", () => {
  it("getWithEtag reports the written etag and upload time of the latest version", async () => {
    const store = await openStore();
    await store.put("snapshots/cas-object.json", { body: textToArrayBuffer("v1"), contentType: "application/json" });
    const first = await store.getWithEtag("snapshots/cas-object.json");
    expect(first).not.toBeNull();
    expect(first?.etag).toBeTruthy();
    expect(first?.uploadedAt).toBeLessThanOrEqual(Date.now());
    expect(new TextDecoder().decode(first?.entry.body ?? new ArrayBuffer(0))).toBe("v1");
    await store.put("snapshots/cas-object.json", { body: textToArrayBuffer("v2"), contentType: "application/json" });
    const second = await store.getWithEtag("snapshots/cas-object.json");
    expect(second?.etag).not.toBe(first?.etag);
  });

  it("putIfMatch refuses create-only, stale, and absent etags; accepts the current etag (R2 onlyIf contract)", async () => {
    const store = await openStore();
    const key = "snapshots/cas-object.json";
    await store.put(key, { body: textToArrayBuffer("v1"), contentType: "application/json" });
    const current = await store.getWithEtag(key);
    if (current === null) throw new Error("test fixture object missing");
    expect(await store.putIfMatch(key, { body: textToArrayBuffer("v2"), contentType: "application/json" }, null)).toBe(false);
    const stale = "00000000000000000000000000000000";
    expect(await store.putIfMatch(key, { body: textToArrayBuffer("stale"), contentType: "application/json" }, stale)).toBe(false);
    expect(await store.putIfMatch("snapshots/absent-object.json", { body: textToArrayBuffer("create"), contentType: "application/json" }, "e-anything")).toBe(false);
    expect(await store.putIfMatch(key, { body: textToArrayBuffer("v2"), contentType: "application/json" }, current.etag)).toBe(true);
    expect(new TextDecoder().decode((await store.get(key))?.body ?? new ArrayBuffer(0))).toBe("v2");
  });
});
