/**
 * Snapshot activation branches on the worker path: recycled-task expiry,
 * missing staged uploads, already-current attempts, recycle-fence refusal,
 * lost pointer receipts, and malformed pointer task records.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { candidateFromRows } from "../src/publish/candidate-export";
import { buildManifest, type SnapshotManifest } from "../src/publish/manifest";
import type { ObjectStore } from "../src/publish/object-store";
import { parsePointer, readPointer, writePointer } from "../src/publish/pointer";
import { publishSnapshot, type PublishResult } from "../src/publish/snapshot";
import { activateCandidate } from "../src/publish/snapshot-activation";
import { dataPrefix, manifestKey } from "../src/publish/snapshot-store";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

const TASK = { sourceRunId: "daily-x", createdAt: "2026-08-14T00:00:00.000Z" };

afterEach(() => {
  vi.restoreAllMocks();
});

async function fixture(snapshotId: string): Promise<{
  candidate: Awaited<ReturnType<typeof candidateFromRows>>;
  manifest: SnapshotManifest;
}> {
  const candidate = await candidateFromRows(
    { works: [], points: [], aliases: [], series: [], provenance: [], media: [] },
    dataPrefix(snapshotId),
  );
  const manifest = buildManifest(candidate, snapshotId, TASK.sourceRunId, TASK.createdAt);
  return { candidate, manifest };
}

function stagingFailure(result: PublishResult): string {
  expect(result.status).toBe("stagingFailed");
  return (result as Extract<PublishResult, { status: "stagingFailed" }>).reason;
}

describe("snapshot activation replay and staging failures", () => {
  it("expires a recorded task whose manifest has already been recycled", async () => {
    const { store } = inMemoryObjectStore();
    await writePointer(store, {
      current: null,
      previous: null,
      gcBeforeMs: 0,
      recentTasks: [{ ...TASK, snapshotId: "snap-recycled" }],
    });

    const result = await publishSnapshot({ query: fakeTableRows({}), store }, TASK);

    expect(result).toEqual({
      status: "expired",
      reason: "publish task daily-x@2026-08-14T00:00:00.000Z already activated snap-recycled, whose manifest has been recycled",
    });
  });

  it("fails staging and sweeps its keys when staged uploads cannot be verified", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { store } = inMemoryObjectStore();
    const missingUploads: ObjectStore = { ...store, list: () => Promise.resolve([]) };
    const { candidate, manifest } = await fixture("snap-missing-upload");

    const result = await activateCandidate(missingUploads, candidate, manifest, TASK);

    expect(stagingFailure(result)).toContain("staged snapshot snap-missing-upload is missing expected keys");
    expect(await store.list("snapshots/snap-missing-upload")).toEqual([]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});

describe("snapshot activation pointer outcomes", () => {
  it("reports published without rewriting a pointer that already names the attempt", async () => {
    const { store } = inMemoryObjectStore();
    const { candidate, manifest } = await fixture("snap-already-current");
    const pointer = { current: "snap-already-current", previous: "snap-prev", gcBeforeMs: 0, recentTasks: [] };
    await writePointer(store, pointer);

    const result = await activateCandidate(store, candidate, manifest, TASK);

    expect(result).toEqual({ status: "published", snapshot: manifest, replayed: false });
    expect(await readPointer(store)).toEqual(pointer);
  });

  it("refuses activation and sweeps staging uploaded before GC's recycle fence", async () => {
    const { store } = inMemoryObjectStore(() => 0);
    const { candidate, manifest } = await fixture("snap-fenced");
    await writePointer(store, { current: "snap-live", previous: null, gcBeforeMs: 1000, recentTasks: [] });

    const result = await activateCandidate(store, candidate, manifest, TASK);

    expect(result).toEqual({
      status: "expired",
      reason: "snapshot snap-fenced was uploaded before GC's recycle fence; activation refused",
    });
    expect(await store.list("snapshots/snap-fenced")).toEqual([]);
    expect((await readPointer(store)).current).toBe("snap-live");
  });
});

describe("snapshot activation lost receipts and pointer parsing", () => {
  it("keeps staged keys and reports failure when a lost pointer receipt lands but its manifest is unreadable", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { store } = inMemoryObjectStore();
    const { candidate, manifest } = await fixture("snap-lost-receipt");
    const manifestObjectKey = manifestKey(manifest.snapshotId);
    const receiptLost: ObjectStore = {
      ...store,
      putIfMatch: async (key, entry, etag) => {
        await store.putIfMatch(key, entry, etag);
        await store.delete(manifestObjectKey);
        throw new Error("receipt lost");
      },
    };

    const result = await activateCandidate(receiptLost, candidate, manifest, TASK);

    expect(stagingFailure(result)).toContain("pointer flip failed for snap-lost-receipt");
    expect((await readPointer(store)).current).toBe("snap-lost-receipt");
    expect(await store.get(manifestObjectKey)).toBeNull();
    expect(await store.list("snapshots/snap-lost-receipt")).toHaveLength(6);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it("ignores malformed recent task entries when parsing the pointer", () => {
    const parsed = parsePointer(JSON.stringify({
      current: "snap-a",
      previous: null,
      gcBeforeMs: 5,
      recentTasks: [null, "bad", { ...TASK, snapshotId: "snap-1" }],
    }));

    expect(parsed).toEqual({
      current: "snap-a",
      previous: null,
      gcBeforeMs: 5,
      recentTasks: [{ ...TASK, snapshotId: "snap-1" }],
    });
  });
});
