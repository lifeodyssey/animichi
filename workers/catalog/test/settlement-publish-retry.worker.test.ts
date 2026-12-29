/**
 * The fresh-activation retry settlement (`publishedFresh` in
 * `src/publish/daily-snapshot.ts` + the scanless assembly in
 * `src/settlement/`): a same-day retry that reused the complete run row yet
 * ACTIVATED the snapshot fresh settles real evidence — `due` derived from the
 * run row's published works, `attempted: 0` (this retry ingested nothing),
 * `scanned` true only for the empty completed run — while an ordinary replay
 * and a failed publish still emit nothing.
 */
import { expect, it } from "vitest";
import { publishAfterRun } from "../src/publish/daily-snapshot";
import type { DailyRunOutcome } from "../src/publish/daily-snapshot";
import { emitRunSettlement } from "../src/settlement/emit";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { manifestKey } from "../src/publish/snapshot-store";
import { POINTER_KEY, type SnapshotPointer } from "../src/publish/pointer";
import type { SnapshotManifest } from "../src/publish/manifest";
import type { ObjectStore } from "../src/publish/object-store";

const RUN_ID = "daily-2026-12-29";

function manifestFor(snapshotId: string, counts: { works: number; points: number; provenance: number }): SnapshotManifest {
  return {
    schemaVersion: "1", snapshotId, sourceRunId: RUN_ID, createdAt: "2026-12-29T00:00:00Z",
    objects: [], counts: { ...counts, aliases: 0, series: 0, media: 0 }, compatibility: { min: "1", max: "1" },
  };
}

async function activate(store: ObjectStore, manifest: SnapshotManifest): Promise<void> {
  const pointer: SnapshotPointer = { current: manifest.snapshotId, previous: null, gcBeforeMs: 0, recentTasks: [] };
  const json = (value: unknown) => ({ body: new TextEncoder().encode(JSON.stringify(value)).slice().buffer, contentType: "application/json" });
  await store.put(POINTER_KEY, json(pointer));
  await store.put(manifestKey(manifest.snapshotId), json(manifest));
}

function outcomeFor(scan?: { due: number; attempted: number }): DailyRunOutcome {
  return { status: "complete", runId: RUN_ID, createdAt: "2026-12-29T00:00:00Z", scan };
}

function freshOutcome(scanless: boolean, replayed: boolean): Promise<DailyRunOutcome> {
  return publishAfterRun(inMemoryObjectStore().store, {
    runDailyIngest: () => Promise.resolve(outcomeFor(scanless ? undefined : { due: 2, attempted: 2 })),
    publishRun: () => Promise.resolve({ status: "published", snapshot: manifestFor("snap-x", { works: 2, points: 2, provenance: 2 }), replayed }),
    gcSnapshots: () => Promise.resolve({ deleted: 0, retained: [] }),
  });
}

function telemetryOf(lines: string[]): { environment: "production"; sink: (line: string) => void } {
  return { environment: "production", sink: (line) => { lines.push(line); } };
}

function settled(lines: readonly string[]): Record<string, unknown> {
  const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(events).toHaveLength(1);
  const [event] = events;
  if (event === undefined) throw new Error("unreachable: length pinned");
  return event;
}

/** The activated store of a fresh publish over two committed works. */
async function activatedStore(manifest: SnapshotManifest): Promise<ObjectStore> {
  const memory = inMemoryObjectStore();
  await activate(memory.store, manifest);
  return memory.store;
}

it("a scanless outcome that activated fresh carries publishedFresh; a scanned or replayed one never does", async () => {
  expect((await freshOutcome(true, false)).publishedFresh).toBe(true);
  expect((await freshOutcome(false, false)).publishedFresh).toBeUndefined();
  expect((await freshOutcome(true, true)).publishedFresh).toBeUndefined();
});

it("the fresh-activation retry settles the run row's evidence: derived due, zero attempts, scanned false", async () => {
  const query = fakeCatalogPrisma(
    [{ published_versions: { "778899": 1, "556677": 1 }, failures: [] }],
    [{ id: "778899" }, { id: "556677" }],
    [{ id: "pt-1" }, { id: "pt-2" }],
    [{ id: "pr-1" }],
  );
  const manifest = manifestFor("snap-daily-2026-12-29-aa", { works: 2, points: 2, provenance: 1 });
  const store = await activatedStore(manifest);
  const lines: string[] = [];
  const outcome = { ...outcomeFor(undefined), publishedFresh: true };
  await emitRunSettlement(query, telemetryOf(lines), store, "daily", outcome, 800);
  expect(settled(lines)).toEqual(expect.objectContaining({
    kind: "daily", runId: RUN_ID, due: 2, attempted: 0, committedWorks: 2,
    points: 2, provenance: 1, scanned: false, activated: true,
    snapshotId: manifest.snapshotId, sourceRunId: RUN_ID,
    snapshotWorks: 2, snapshotPoints: 2, snapshotProvenance: 1, failures: 0,
  }));
});

it("the empty completed run's fresh-activation retry reports due 0 with scanned true — the genuine empty scan's truth", async () => {
  const query = fakeCatalogPrisma([{ published_versions: {}, failures: [] }]);
  const manifest = manifestFor("snap-daily-2026-12-29-bb", { works: 0, points: 0, provenance: 0 });
  const store = await activatedStore(manifest);
  const lines: string[] = [];
  const outcome = { ...outcomeFor(undefined), publishedFresh: true };
  await emitRunSettlement(query, telemetryOf(lines), store, "daily", outcome, 400);
  expect(settled(lines)).toEqual(expect.objectContaining({
    due: 0, attempted: 0, committedWorks: 0, scanned: true, activated: true,
    snapshotWorks: 0, sourceRunId: RUN_ID,
  }));
});

it("the scanless outcome without publishedFresh emits nothing — the replay suppression stands", async () => {
  const query = fakeCatalogPrisma([{ published_versions: { "778899": 1 }, failures: [] }]);
  const lines: string[] = [];
  await emitRunSettlement(query, telemetryOf(lines), null, "daily", outcomeFor(undefined), 100);
  expect(lines).toEqual([]);
});


it("a throwing manifest read drops the settlement entirely — never a fabricated inactivation", async () => {
  const query = fakeCatalogPrisma(
    [{ published_versions: { "778899": 1 }, failures: [] }],
    [{ id: "778899" }],
    [{ id: "pt-1" }],
    [{ id: "pr-1" }],
  );
  // The pointer says a snapshot is active but its manifest object cannot be
  // read back — the one shape that must never read as `activated: false`.
  const memory = inMemoryObjectStore();
  const pointer: SnapshotPointer = { current: "snap-daily-2026-12-29-zz", previous: null, gcBeforeMs: 0, recentTasks: [] };
  await memory.store.put(POINTER_KEY, { body: new TextEncoder().encode(JSON.stringify(pointer)).slice().buffer, contentType: "application/json" });
  // The manifest object exists in the store, but reading it fails
  // transiently — the exact shape an R2 outage produces. A missing OBJECT
  // (never staged) is a different, legitimate inactivation; a THROW is not.
  const manifest = manifestFor("snap-daily-2026-12-29-zz", { works: 1, points: 1, provenance: 1 });
  const json = { body: new TextEncoder().encode(JSON.stringify(manifest)).slice().buffer, contentType: "application/json" };
  await memory.store.put(manifestKey(manifest.snapshotId), json);
  const throwing: ObjectStore = {
    ...memory.store,
    get: (key) => key.startsWith("snapshots/") && key.endsWith("/manifest.json")
      ? Promise.reject(new Error("r2 read timeout"))
      : memory.store.get(key),
  };
  const lines: string[] = [];
  await emitRunSettlement(query, telemetryOf(lines), throwing, "daily", outcomeFor({ due: 1, attempted: 1 }), 500);
  expect(lines).toEqual([]);
});

it("a pass whose pointer never advanced still emits activated false — the legitimate inactivation", async () => {
  const query = fakeCatalogPrisma(
    [{ published_versions: { "778899": 1 }, failures: [] }],
    [{ id: "778899" }],
    [{ id: "pt-1" }],
    [{ id: "pr-1" }],
  );
  // No pointer at all in the store: the publish never activated, which is
  // the truth `activated: false` exists to tell.
  const memory = inMemoryObjectStore();
  const lines: string[] = [];
  await emitRunSettlement(query, telemetryOf(lines), memory.store, "daily", outcomeFor({ due: 1, attempted: 1 }), 500);
  expect(settled(lines)).toEqual(expect.objectContaining({
    activated: false, snapshotId: null, sourceRunId: null,
    snapshotWorks: null, committedWorks: 1,
  }));
});

it("another run's live snapshot still reads as no activation of this run — the legitimate mismatch", async () => {
  const query = fakeCatalogPrisma(
    [{ published_versions: { "778899": 1 }, failures: [] }],
    [{ id: "778899" }],
    [{ id: "pt-1" }],
    [{ id: "pr-1" }],
  );
  const other = { ...manifestFor("snap-other", { works: 1, points: 1, provenance: 1 }), sourceRunId: "daily-2026-12-28" };
  const store = await activatedStore(other);
  const lines: string[] = [];
  await emitRunSettlement(query, telemetryOf(lines), store, "daily", outcomeFor({ due: 1, attempted: 1 }), 500);
  expect(settled(lines)).toEqual(expect.objectContaining({
    activated: false, snapshotId: null, sourceRunId: null,
  }));
});
