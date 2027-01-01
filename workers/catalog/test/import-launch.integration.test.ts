/**
 * Integration suite for the staging import's launch compatibility
 * (`src/import/import-snapshot.ts` `isSourceRunId`): a REAL published launch
 * snapshot — produced by `publishLaunchSnapshot` through the launch validator
 * over seeded launch rows — imports end to end through `runImportJob` with
 * all 21 works intact, while malformed and non-final launch ids are refused
 * exactly like any other invalid source run.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { isSourceRunId } from "../src/import/import-snapshot";
import { LAUNCH_WORK_IDS } from "../src/ingest/launch-works";
import { publishLaunchSnapshot } from "../src/scheduled/launch-catalog";
import { runImportJob } from "../src/import/schedule";
import { readPointer } from "../src/publish/pointer";
import { arrayBufferToText } from "../src/publish/bytes";
import { manifestKey } from "../src/publish/snapshot-store";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { fakeSnapshotSource } from "./fakes/fake-snapshot-source";
import type pg from "pg";

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

let seams: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
}, 120_000);

afterAll(async () => {
  await seams.dispose();
});

/** Seed the full launch catalog: every work with one distinct point, its provenance, one alias, one series chain. */
async function seedLaunchCatalog(): Promise<void> {
  for (const [index, workId] of LAUNCH_WORK_IDS.entries()) {
    await pool.query("INSERT INTO bangumi (id, title) VALUES ($1, $2)", [workId, "launch work " + workId]);
    const lng = 139.6 + index / 50;
    await pool.query(
      "INSERT INTO points (id, bangumi_id, name, episode, location)"
      + " VALUES ($1, $2, 'gate', 1, ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)",
      ["pt-" + workId, workId, lng, 36.1],
    );
    await pool.query(
      "INSERT INTO catalog_provenance (scope, entity_id, work_id, source) VALUES ('work', $1, $1, 'bangumi')",
      [workId],
    );
    await pool.query(
      "INSERT INTO catalog_provenance (scope, entity_id, work_id, source) VALUES ('point', $1, $2, 'anitabi')",
      ["pt-" + workId, workId],
    );
  }
  await pool.query(
    "INSERT INTO media_assets (point_id, r2_key, content_hash, tombstoned) VALUES ($1, $2, $3, false)",
    ["pt-160209", "points/pt", "aa".repeat(32)],
  );
  await pool.query(
    "INSERT INTO aliases (bangumi_id, alias, alias_normalized, source, priority) VALUES ($1, 'alias', 'alias', 'bangumi', 1)",
    [LAUNCH_WORK_IDS[0]],
  );
  await pool.query(
    "INSERT INTO series_edges (from_bangumi_id, to_bangumi_id, relation) VALUES ($1, $2, 'sequel')",
    ["160209", "259"],
  );
}

/** Capture the store's current snapshot into a fake import source. */
async function captureSource(store: ReturnType<typeof inMemoryObjectStore>["store"]): Promise<ReturnType<typeof fakeSnapshotSource>> {
  const pointer = await readPointer(store);
  if (pointer.current === null) throw new Error("no active snapshot to capture");
  const manifestEntry = await store.get(manifestKey(pointer.current));
  if (manifestEntry === null) throw new Error("missing manifest object");
  const manifest = JSON.parse(arrayBufferToText(manifestEntry.body)) as NonNullable<Parameters<ReturnType<typeof fakeSnapshotSource>["setManifest"]>[0]>;
  const fake = fakeSnapshotSource();
  fake.setManifest(manifest);
  for (const object of manifest.objects) {
    const entry = await store.get(object.key);
    if (entry === null) throw new Error("missing object " + object.key);
    fake.objects().set(object.key, { body: entry.body });
  }
  return fake;
}

async function workIds(): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>("SELECT id FROM bangumi ORDER BY id");
  return rows.map((row) => row.id);
}

databaseDescribe("the launch snapshot imports end to end", () => {
  it.each(["", "-r2", "-r10"])("a real published launch snapshot passes runImportJob with all 21 works %s", async (suffix) => {
    await truncateCatalogPool(pool);
    await seedLaunchCatalog();
    const objectStore = inMemoryObjectStore();
    const published = await publishLaunchSnapshot(query, objectStore.store, "launch-2026-12-28-c" + suffix, "2026-12-28T12:17:00Z");
    expect(published.status === "published" ? "published" : "INVALID: " + String((published as { reason?: unknown }).reason)).toBe("published");

    // Capture the snapshot, reset the plane to a staging-shaped baseline, import.
    const source = await captureSource(objectStore.store);
    await truncateCatalogPool(pool);
    const result = await runImportJob(query, source.source);
    expect(result.status).toBe("imported");
    expect(await workIds()).toEqual([...LAUNCH_WORK_IDS].sort());
    const { rows: pointCount } = await pool.query<{ c: string }>("SELECT count(*) AS c FROM points");
    expect(Number(pointCount[0]?.c)).toBe(LAUNCH_WORK_IDS.length);
  }, 180_000);

  it("intermediate batch ids and malformed dates are refused like any invalid source run", async () => {
    await truncateCatalogPool(pool);
    await seedLaunchCatalog();
    const objectStore = inMemoryObjectStore();
    const published = await publishLaunchSnapshot(query, objectStore.store, "launch-2026-12-28-c", "2026-12-28T12:17:00Z");
    expect(published.status).toBe("published");
    const source = await captureSource(objectStore.store);

    for (const bad of ["launch-2026-12-28-a", "launch-2026-12-28-b", "launch-2026-13-40-c", "launch-2026-12-28", "canary-2026-12-28"]) {
      const manifest = source.manifest();
      if (manifest === null) throw new Error("capture lost its manifest");
      source.setManifest({ ...manifest, sourceRunId: bad });
      await truncateCatalogPool(pool);
      const result = await runImportJob(query, source.source);
      expect(result).toEqual({ status: "invalid", reason: "snapshot missing a valid source run" });
      expect(await workIds()).toEqual([]);
    }
  }, 180_000);
});

it.each(["2026-02-29-c", "2026-12-28-c-r1", "2026-12-28-c-r02", "2026-12-28-a-r2", "2026-12-28-b-r10"])("rejects %s", (tail) => {
  expect(isSourceRunId("launch-" + tail)).toBe(false);
});
