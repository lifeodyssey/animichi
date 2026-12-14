/**
 * GC recycle-fence branches on the worker path: an already-past fence sweeps
 * without a pointer write, an exhausted CAS loop sweeps nothing, and stray
 * snapshots-namespace keys without a prefix separator are ignored.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ObjectStore } from "../src/publish/object-store";
import { readPointer, writePointer } from "../src/publish/pointer";
import {
  GC_FENCE_CAS_ATTEMPTS, GC_UNREFERENCED_GRACE_MS, gcSnapshots,
} from "../src/publish/snapshot-gc";
import { textToArrayBuffer } from "../src/publish/bytes";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

const AGED_NOW_MS = GC_UNREFERENCED_GRACE_MS + 1_000;
const ORPHAN_KEY = "snapshots/snap-orphan/data/works.json";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("snapshot GC fence branches", () => {
  it("sweeps orphans without a pointer write when the fence already passes their uploads", async () => {
    const { store, keys } = inMemoryObjectStore(() => 0);
    await store.put(ORPHAN_KEY, { body: textToArrayBuffer("[]") });
    await writePointer(store, { current: null, previous: null, gcBeforeMs: 1000, recentTasks: [] });

    const result = await gcSnapshots(store, 2, AGED_NOW_MS);

    expect(result).toEqual({ deleted: 1, retained: [] });
    expect(keys()).not.toContain(ORPHAN_KEY);
    expect(await readPointer(store)).toEqual({ current: null, previous: null, gcBeforeMs: 1000, recentTasks: [] });
  });

  it("logs once and sweeps nothing after losing every fence CAS attempt", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { store, keys } = inMemoryObjectStore(() => 0);
    await store.put(ORPHAN_KEY, { body: textToArrayBuffer("[]") });
    let pointerWrites = 0;
    const losingStore: ObjectStore = {
      ...store,
      putIfMatch: () => {
        pointerWrites += 1;
        return Promise.resolve(false);
      },
    };

    const result = await gcSnapshots(losingStore, 2, AGED_NOW_MS);

    expect(result).toEqual({ deleted: 0, retained: [] });
    expect(pointerWrites).toBe(GC_FENCE_CAS_ATTEMPTS);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      `[snapshot] GC lost ${String(GC_FENCE_CAS_ATTEMPTS)} fence races; sweeping nothing this pass`,
    );
    expect(keys()).toContain(ORPHAN_KEY);
  });

  it("ignores a snapshots-namespace key that has no snapshot prefix separator", async () => {
    const { store, keys } = inMemoryObjectStore(() => 0);
    const strayKey = "snapshots/stray";
    await store.put(strayKey, { body: textToArrayBuffer("[]") });

    const result = await gcSnapshots(store, 2, AGED_NOW_MS);

    expect(result).toEqual({ deleted: 0, retained: [] });
    expect(keys()).toContain(strayKey);
  });
});
