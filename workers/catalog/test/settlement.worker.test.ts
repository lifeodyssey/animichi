/**
 * The `catalog_settlement` contract as the emit drivers assemble it
 * (`src/settlement/`): run-scoped counts verified post-commit, the activated
 * snapshot's manifest totals in their own snapshot-scope fields, the
 * rolled-back run's zeros, logger isolation, and redaction — no work id,
 * title or path ever leaves in a settlement line.
 */
import { expect, it } from "vitest";
import { emitFirstFillSettlement, emitRunSettlement, type SettlementTelemetry } from "../src/settlement/emit";
import { emitImportSettlement } from "../src/settlement/import-settlement";
import { assembleRunSettlement } from "../src/settlement/settle";
import type { DailyRunOutcome } from "../src/publish/daily-snapshot";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { manifestKey } from "../src/publish/snapshot-store";
import { POINTER_KEY, type SnapshotPointer } from "../src/publish/pointer";
import type { SnapshotManifest } from "../src/publish/manifest";
import type { ObjectStore } from "../src/publish/object-store";

interface Harness {
  lines: string[];
  telemetry: SettlementTelemetry;
}

function harness(environment: "production" | "staging" | "development" = "production"): Harness {
  const lines: string[] = [];
  return { lines, telemetry: { environment, sink: (line) => { lines.push(line); } } };
}

function events(lines: readonly string[]): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

const RUN_ID = "daily-2026-12-29";

function runOutcome(scan?: { due: number; attempted: number }): DailyRunOutcome {
  return { status: "complete", runId: RUN_ID, createdAt: "2026-12-29T00:00:00Z", scan };
}

/** Seed the store with an activated pointer plus its manifest. */
async function activate(store: ObjectStore, manifest: SnapshotManifest): Promise<void> {
  const pointer: SnapshotPointer = { current: manifest.snapshotId, previous: null, gcBeforeMs: 0, recentTasks: [] };
  const json = (value: unknown) => ({ body: new TextEncoder().encode(JSON.stringify(value)).slice().buffer, contentType: "application/json" });
  await store.put(POINTER_KEY, json(pointer));
  await store.put(manifestKey(manifest.snapshotId), json(manifest));
}

function manifestFor(snapshotId: string, sourceRunId: string, counts: { works: number; points: number; provenance: number }): SnapshotManifest {
  return {
    schemaVersion: "1", snapshotId, sourceRunId, createdAt: "2026-12-29T00:00:00Z",
    objects: [], counts: { ...counts, aliases: 0, series: 0, media: 0 }, compatibility: { min: "1", max: "1" },
  };
}

it("a daily settlement carries verified readback counts, never memory", async () => {
  const query = fakeCatalogPrisma(
    [{ published_versions: { "778899": 1 }, failures: [] }],
    [{ id: "778899" }],
    [{ id: "pt-1" }, { id: "pt-2" }, { id: "pt-3" }],
    [{ id: "pr-1" }, { id: "pr-2" }],
  );
  const { lines, telemetry } = harness();
  await emitRunSettlement(query, telemetry, null, "daily", runOutcome({ due: 5, attempted: 3 }), 1234);
  expect(events(lines)).toEqual([{
    event: "catalog_settlement", env: "production", kind: "daily", runId: RUN_ID, utcDay: "2026-12-29",
    batch: null, due: 5, attempted: 3, committedWorks: 1, points: 3, provenance: 2, failures: 0,
    snapshotWorks: null, snapshotPoints: null, snapshotProvenance: null,
    scanned: true, activated: false, imported: false, snapshotId: null, sourceRunId: null, durationMs: 1234,
  }]);
});

it("a run whose row never committed reports zeros", async () => {
  const query = fakeCatalogPrisma([]);
  const event = await assembleRunSettlement(query, {
    env: "production", kind: "daily", runId: RUN_ID, utcDay: "2026-12-29", batch: null,
    scanned: true, due: 2, attempted: 2, durationMs: 0, store: null,
  });
  expect(event.committedWorks).toBe(0);
  expect(event.points).toBe(0);
  expect(event.provenance).toBe(0);
});

it("an activated daily run keeps run-scoped counts and reports the manifest totals in the snapshot scope", async () => {
  const objectStore = inMemoryObjectStore();
  const manifest = manifestFor("snap-daily-2026-12-29-aa", RUN_ID, { works: 7, points: 21, provenance: 28 });
  await activate(objectStore.store, manifest);
  const failure = { stage: "fetch", bangumiId: "x", reason: "y" };
  const query = fakeCatalogPrisma(
    [{ published_versions: { "778899": 1 }, failures: [failure] }], [{ id: "778899" }], [{ id: "pt-1" }], [{ id: "pr-1" }],
  );
  const event = await assembleRunSettlement(query, {
    env: "production", kind: "daily", runId: RUN_ID, utcDay: "2026-12-29", batch: null,
    scanned: true, due: 1, attempted: 1, durationMs: 0, store: objectStore.store,
  });
  expect(event.activated).toBe(true);
  expect(event.snapshotId).toBe("snap-daily-2026-12-29-aa");
  expect(event.sourceRunId).toBe(RUN_ID);
  expect(event.committedWorks).toBe(1);
  expect(event.points).toBe(1);
  expect(event.provenance).toBe(1);
  expect(event.snapshotWorks).toBe(7);
  expect(event.snapshotPoints).toBe(21);
  expect(event.snapshotProvenance).toBe(28);
  expect(event.failures).toBe(1);
});

it("a snapshot another run sourced is never this run's activation", async () => {
  const objectStore = inMemoryObjectStore();
  await activate(objectStore.store, manifestFor("snap-other", "daily-2026-12-28", { works: 7, points: 21, provenance: 28 }));
  const query = fakeCatalogPrisma(
    [{ published_versions: { "778899": 1 }, failures: [] }],
    [{ id: "778899" }], [{ id: "pt-1" }], [{ id: "pr-1" }],
  );
  const event = await assembleRunSettlement(query, {
    env: "production", kind: "daily", runId: RUN_ID, utcDay: "2026-12-29", batch: null,
    scanned: true, due: 1, attempted: 1, durationMs: 0, store: objectStore.store,
  });
  expect(event.activated).toBe(false);
  expect(event.snapshotId).toBeNull();
  expect(event.committedWorks).toBe(1);
  expect(event.snapshotWorks).toBeNull();
});

it("no scan means no settlement and no readback queries at all", async () => {
  const query = fakeCatalogPrisma();
  const { lines, telemetry } = harness();
  await emitRunSettlement(query, telemetry, null, "daily", runOutcome(undefined), 10);
  expect(lines).toEqual([]);
});

it("development never emits", async () => {
  const query = fakeCatalogPrisma();
  const { lines, telemetry } = harness("development");
  await emitRunSettlement(query, telemetry, null, "daily", runOutcome({ due: 0, attempted: 0 }), 10);
  expect(lines).toEqual([]);
});

it("the first-fill settlement carries the batch letter and verifies against the batch's works", async () => {
  const batchWorks = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({ id }));
  const query = fakeCatalogPrisma(
    [{ published_versions: { a: 1, b: 1 }, failures: [] }], batchWorks, [{ id: "pt-1" }], [{ id: "pr-1" }],
  );
  const { lines, telemetry } = harness();
  const scan = { batch: "B" as const, runId: "launch-2026-12-29-b", missing: 7, works: batchWorks.map((row) => row.id) };
  await emitFirstFillSettlement(query, telemetry, null, scan, 7, 42);
  expect(events(lines)).toEqual([expect.objectContaining({
    kind: "first_fill", batch: "B", runId: "launch-2026-12-29-b", utcDay: "2026-12-29",
    due: 7, attempted: 7, committedWorks: 7, activated: false, imported: false,
    snapshotWorks: null, snapshotPoints: null, snapshotProvenance: null,
  })]);
});

it("a throwing sink never reaches the pipeline", async () => {
  const query = fakeCatalogPrisma([{ published_versions: {}, failures: [] }], [], [], []);
  const telemetry: SettlementTelemetry = { environment: "production", sink: () => { throw new Error("otlp down"); } };
  await emitRunSettlement(query, telemetry, null, "daily", runOutcome({ due: 0, attempted: 0 }), 10);
});

it("the import settlement reads back whole-table totals and re-reads the source manifest", async () => {
  const query = fakeCatalogPrisma(
    [{ id: "w1" }, { id: "w2" }],
    [{ id: "p1" }, { id: "p2" }, { id: "p3" }],
    [{ id: "v1" }],
  );
  const manifest = manifestFor("snap-daily-2026-12-29-zz", RUN_ID, { works: 2, points: 3, provenance: 1 });
  const source = { currentManifest: () => Promise.resolve(manifest), readObject: () => Promise.resolve(null) };
  const { lines, telemetry } = harness("staging");
  const atImportTime = () => Date.UTC(2026, 11, 29, 3, 0, 0);
  await emitImportSettlement(query, telemetry, source, { status: "imported", snapshotId: manifest.snapshotId }, 500, atImportTime);
  expect(events(lines)).toEqual([expect.objectContaining({
    env: "staging", kind: "import", runId: "import-2026-12-29", utcDay: "2026-12-29",
    committedWorks: 2, points: 3, provenance: 1, failures: 0, imported: true, activated: true,
    snapshotWorks: 2, snapshotPoints: 3, snapshotProvenance: 1,
    snapshotId: manifest.snapshotId, sourceRunId: RUN_ID, batch: null, scanned: false, due: 0,
  })]);
});

it("an invalid import settles as one failure with zero counts", async () => {
  const query = fakeCatalogPrisma();
  const source = { currentManifest: () => Promise.resolve(null), readObject: () => Promise.resolve(null) };
  const { lines, telemetry } = harness("staging");
  await emitImportSettlement(query, telemetry, source, { status: "invalid", reason: "no snapshot to import" }, 100, () => Date.UTC(2026, 11, 29));
  expect(events(lines)).toEqual([expect.objectContaining({
    kind: "import", imported: false, activated: false, failures: 1,
    committedWorks: 0, points: 0, provenance: 0, snapshotWorks: null, snapshotId: null, sourceRunId: null,
  })]);
});

it("no settlement line carries a work id", async () => {
  const query = fakeCatalogPrisma(
    [{ published_versions: { "778899": 1 }, failures: [] }], [{ id: "778899" }], [{ id: "pt-x" }], [{ id: "pr-x" }],
  );
  const { lines, telemetry } = harness();
  await emitRunSettlement(query, telemetry, null, "daily", runOutcome({ due: 1, attempted: 1 }), 10);
  for (const line of lines) {
    expect(line).not.toContain("778899");
    expect(line).not.toContain("pt-x");
  }
});
