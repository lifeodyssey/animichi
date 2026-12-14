/**
 * SUT: publishSnapshot under same-day re-publishes.
 *
 * A run id is the UTC date (dailyRunKey), so every re-run of one day reuses
 * the same sourceRunId. These tests pin two contracts of the publish pipeline:
 *   1. a same-day re-publish is a NEW immutable snapshot in its own prefix —
 *      built from DIFFERENT business content, it never overwrites the live
 *      version's objects (every one of the first version's 7 keys stays
 *      byte-identical and readable), `previous` keeps pointing at the
 *      truly-previous activated snapshot (never at the new current itself),
 *      and the new version's objects carry the new content;
 *   2. a publish task retried after it already activated (same sourceRunId
 *      AND same createdAt) replays idempotently — same manifest, no re-staging.
 * Mid-activation failures moved to snapshot-failure-cleanup.worker.test.ts and
 * snapshot-lost-receipt-recovery.worker.test.ts; legacy-format coexistence to
 * snapshot-legacy-format.worker.test.ts.
 */
import { describe, expect, it } from "vitest";
import { publishSnapshot, readManifest, rollbackToPrevious, type PublishResult } from "../src/publish/snapshot";
import { readPointer } from "../src/publish/pointer";
import { gcSnapshots, GC_UNREFERENCED_GRACE_MS } from "../src/publish/snapshot-gc";
import type { ObjectStore, ObjectStoreEntry } from "../src/publish/object-store";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore, entryText } from "./fakes/in-memory-object-store";

/** The first business content of the day. */
function luckyStarRows() {
  return fakeTableRows({ bangumi: [{ id: "w1", title: "Lucky Star" }] });
}

/** The SAME DAY re-run's different business content. */
function haruhiRows() {
  return fakeTableRows({ bangumi: [{ id: "w1", title: "Haruhi Suzumiya" }] });
}

/** The bytes of an object an assertion above already pinned as present. */
function objectBody(entry: ObjectStoreEntry | null): ArrayBuffer {
  if (entry === null) throw new Error("expected a stored object");
  return entry.body;
}

/** Assert a published outcome and return it. */
function publishedResult(result: PublishResult): Extract<PublishResult, { status: "published" }> {
  if (result.status !== "published") throw new Error(`expected published, got ${result.status}`);
  return result;
}

/** Publish through the given rows and assert activation, returning the manifest's snapshot id. */
async function publishOk(store: ObjectStore, rows: () => ReturnType<typeof luckyStarRows>, sourceRunId: string, createdAt: string): Promise<string> {
  const result = await publishSnapshot({ query: rows(), store }, { sourceRunId, createdAt });
  expect(result.status).toBe("published");
  if (result.status !== "published") throw new Error("expected published");
  return result.snapshot.snapshotId;
}

/** Capture every object under a snapshot prefix, byte for byte. */
async function snapshotBodies(store: ObjectStore, snapshotId: string): Promise<Map<string, ArrayBuffer>> {
  const manifest = await readManifest(store, snapshotId);
  expect(manifest, `manifest of ${snapshotId}`).not.toBeNull();
  const keys = [...(manifest?.objects ?? []).map((object) => object.key), `snapshots/${snapshotId}/manifest.json`];
  expect(keys.length).toBe(7);
  const bodies = new Map<string, ArrayBuffer>();
  for (const key of keys) {
    const entry = await store.get(key);
    expect(entry, key).not.toBeNull();
    if (entry !== null) bodies.set(key, entry.body);
  }
  return bodies;
}

describe("publishSnapshot same-day re-publish immutability", () => {
  it("a same-day re-publish writes a distinct immutable prefix and keeps the true previous through GC", async () => {
    const { store, keys } = inMemoryObjectStore();
    const idA = await publishOk(store, luckyStarRows, "daily-2026-08-13", "2026-08-13T00:00:00.000Z");
    const idB = await publishOk(store, luckyStarRows, "daily-2026-08-14", "2026-08-14T06:00:00.000Z");
    const idB2 = await publishOk(store, luckyStarRows, "daily-2026-08-14", "2026-08-14T15:00:00.000Z");

    expect(idB2).not.toBe(idB);
    const pointer = await readPointer(store);
    expect(pointer).toMatchObject({ current: idB2, previous: idB });
    expect(pointer.current).not.toBe(pointer.previous);

    await gcSnapshots(store, 2, GC_UNREFERENCED_GRACE_MS + Date.now());
    expect(await readManifest(store, idB)).not.toBeNull();
    expect(keys()).toContain(`snapshots/${idB}/data/works.json`);
    // The pre-same-day version A is neither current nor previous, so GC sweeps it.
    expect(await readManifest(store, idA)).toBeNull();

    const rolledBack = await rollbackToPrevious({ query: luckyStarRows(), store });
    expect(rolledBack?.snapshotId).toBe(idB);
  });

  it("a same-day re-publish of different content keeps the live version byte-identical and stages the new content", async () => {
    const { store } = inMemoryObjectStore();
    const idFirst = await publishOk(store, luckyStarRows, "daily-2026-08-14", "2026-08-14T06:00:00.000Z");
    const beforeBodies = await snapshotBodies(store, idFirst);

    const idSecond = await publishOk(store, haruhiRows, "daily-2026-08-14", "2026-08-14T15:00:00.000Z");

    expect(idSecond).not.toBe(idFirst);
    for (const [key, body] of beforeBodies) {
      expect(await store.get(key), key).not.toBeNull();
      expect((await store.get(key))?.body, key).toEqual(body);
    }
    const works = await store.get(`snapshots/${idSecond}/data/works.json`);
    expect(works).not.toBeNull();
    expect(entryText(objectBody(works))).toContain("Haruhi Suzumiya");
    const firstWorks = await store.get(`snapshots/${idFirst}/data/works.json`);
    expect(firstWorks).not.toBeNull();
    expect(entryText(objectBody(firstWorks))).toContain("Lucky Star");
    expect(await readPointer(store)).toMatchObject({ current: idSecond, previous: idFirst });
  });
});

describe("publishSnapshot idempotent replay of an activated task", () => {
  it("re-publishing the exact activation (same run id AND same createdAt) replays without a new version", async () => {
    const { store, keys } = inMemoryObjectStore();
    const input = { sourceRunId: "daily-2026-08-14", createdAt: "2026-08-14T06:00:00.000Z" };
    const first = publishedResult(await publishSnapshot({ query: luckyStarRows(), store }, input));
    const keysAfterFirst = keys();

    const replay = publishedResult(await publishSnapshot({ query: luckyStarRows(), store }, input));

    expect(replay.snapshot).toEqual(first.snapshot);
    expect(replay.replayed).toBe(true);
    expect(await readPointer(store)).toMatchObject({ current: first.snapshot.snapshotId, previous: null });
    expect(keys()).toEqual(keysAfterFirst);
  });
});
