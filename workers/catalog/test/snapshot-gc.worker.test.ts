/**
 * Snapshot GC worker tests (issue #1012, AC4 support).
 *
 * gcSnapshots keeps the N (current) and N-1 (previous) snapshot prefixes of
 * BOTH its pre-list and post-list pointer reads plus the live pointer, and
 * cannot delete an object reachable from either manifest. Unreferenced keys
 * are swept only once their grace window (GC_UNREFERENCED_GRACE_MS) has
 * passed, so an in-flight publish's staging is never deleted; aged
 * staged-but-never-activated candidates are swept (AC6's no-leak guarantee).
 * The clock is injected — no test sleeps.
 */
import { describe, expect, it } from "vitest";
import { gcSnapshots, GC_UNREFERENCED_GRACE_MS } from "../src/publish/snapshot-gc";
import { writePointer } from "../src/publish/pointer";
import { textToArrayBuffer } from "../src/publish/bytes";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

/** A GC nowMs safely beyond every fixture's grace window, measured from the real upload clock. */
const agedNowMs = () => Date.now() + GC_UNREFERENCED_GRACE_MS + 1_000;

describe("gcSnapshots N and N-1 retention (AC4 support)", () => {
  it("retains current + previous snapshots and the pointer, deleting older snapshots", async () => {
    const { store, keys } = inMemoryObjectStore();
    await Promise.all([
      store.put("snapshots/snap-a/data/works.json", { body: textToArrayBuffer("{}") }),
      store.put("snapshots/snap-a/manifest.json", { body: textToArrayBuffer("{}") }),
      store.put("snapshots/snap-b/data/points.json", { body: textToArrayBuffer("[]") }),
      store.put("snapshots/snap-c/data/aliases.json", { body: textToArrayBuffer("[]") }),
      store.put("snapshots/pointer.json", { body: textToArrayBuffer("{}") }),
    ]);
    await writePointer(store, { current: "snap-b", previous: "snap-a", gcBeforeMs: 0, recentTasks: [] });

    const result = await gcSnapshots(store, 2, agedNowMs());

    expect(result.deleted).toBe(1);
    expect(keys()).toEqual([
      "snapshots/snap-a/data/works.json", "snapshots/snap-a/manifest.json",
      "snapshots/snap-b/data/points.json", "snapshots/pointer.json",
    ].sort());
    expect(keys()).toContain("snapshots/pointer.json");
  });

  it("never deletes an object reachable from the current manifest", async () => {
    const { store, keys } = inMemoryObjectStore();
    await store.put("snapshots/snap-a/data/works.json", { body: textToArrayBuffer("{}") });
    await writePointer(store, { current: "snap-a", previous: null, gcBeforeMs: 0, recentTasks: [] });

    const result = await gcSnapshots(store, 2, agedNowMs());

    expect(result.deleted).toBe(0);
    expect(keys()).toEqual(["snapshots/snap-a/data/works.json", "snapshots/pointer.json"].sort());
  });

  it("never sweeps an unreferenced prefix younger than the grace window, then sweeps it once aged", async () => {
    let now = 0;
    const { store, keys } = inMemoryObjectStore(() => now);
    await store.put("snapshots/snap-staging/data/works.json", { body: textToArrayBuffer("{}") });
    await store.put("snapshots/snap-staging/manifest.json", { body: textToArrayBuffer("{}") });
    await writePointer(store, { current: "snap-live", previous: null, gcBeforeMs: 0, recentTasks: [] });

    const inFlight = await gcSnapshots(store, 2, now + 1_000);

    expect(inFlight.deleted).toBe(0);
    expect(keys()).toContain("snapshots/snap-staging/data/works.json");

    now = GC_UNREFERENCED_GRACE_MS + 1_000;
    const aged = await gcSnapshots(store, 2, now + GC_UNREFERENCED_GRACE_MS + 1);

    expect(aged.deleted).toBe(2);
    expect(keys()).not.toContain("snapshots/snap-staging/data/works.json");
  });

  it("rejects a retention window below N and N-1", async () => {
    const { store } = inMemoryObjectStore();
    await expect(gcSnapshots(store, 1)).rejects.toThrow(/keep must be >= 2/);
  });
});
