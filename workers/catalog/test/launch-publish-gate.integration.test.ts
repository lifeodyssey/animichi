/**
 * Integration suite for the launch publishability unification
 * (`src/publish/launch-verify.ts`) and the export's referential pruning
 * (`src/publish/export-prune.ts` through `publishSnapshot`):
 *
 *   - the cross-work same-episode duplicate merge decides verification the
 *     same way it decides the candidate: a work whose every point merges away
 *     behind another work's earlier-id row does NOT verify, so the fill can
 *     never deadlock 21/21 against a publish that refuses forever;
 *   - a duplicate point merged away by the gate leaves zero dangling
 *     references in the activated snapshot: its point-scoped provenance and
 *     its media row are pruned from the export with it.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { verifyLaunchWorksMerged } from "../src/publish/launch-verify";
import { publishSnapshot } from "../src/publish/snapshot";
import { exportObjectKey } from "../src/publish/candidate-export";
import { arrayBufferToText } from "../src/publish/bytes";
import { readPointer } from "../src/publish/pointer";
import { dataPrefix } from "../src/publish/snapshot-store";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import type pg from "pg";

let seams: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
}, 120_000);

afterAll(async () => {
  await seams.dispose();
});

/** One work with one point at a given position, episode and id, plus its work provenance. */
async function seedWorkWithPoint(
  workId: string,
  pointId: string,
  episode: number,
  lng: number,
  lat: number,
): Promise<void> {
  await pool.query("INSERT INTO bangumi (id, title) VALUES ($1, $2)", [workId, "work " + workId]);
  await pool.query(
    "INSERT INTO points (id, bangumi_id, name, episode, location)"
    + " VALUES ($1, $2, 'gate', $3, ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography)",
    [pointId, workId, episode, lng, lat],
  );
  await pool.query(
    "INSERT INTO catalog_provenance (scope, entity_id, work_id, source) VALUES ('work', $1, $1, 'bangumi')",
    [workId],
  );
}

/** Read one exported object kind of the currently active snapshot, parsed. */
async function activeRows(store: ReturnType<typeof inMemoryObjectStore>["store"], kind: string): Promise<readonly Record<string, unknown>[]> {
  const pointer = await readPointer(store);
  if (pointer.current === null) throw new Error("no active snapshot");
  const entry = await store.get(exportObjectKey(dataPrefix(pointer.current), kind as never));
  if (entry === null) throw new Error("missing object " + kind);
  return JSON.parse(arrayBufferToText(entry.body)) as readonly Record<string, unknown>[];
}

databaseDescribe("the cross-work duplicate merge decides verification", () => {
  it("only the earlier-id row's owner verifies when two launch works share one episode spot", async () => {
    await truncateCatalogPool(pool);
    // The exact r2 reproduction: the same episode, coordinates within the
    // dedupe radius, across two works. Ids order `aaa` before `bbb`, so the
    // merge keeps `aaa` and erases `bbb` from the canonical set.
    await seedWorkWithPoint("100", "aaa", 1, 139.6, 36.1);
    await seedWorkWithPoint("200", "bbb", 1, 139.60001, 36.10001);
    const verified = await verifyLaunchWorksMerged(query, ["100", "200"]);
    expect(verified).toEqual(new Set(["100"]));
  }, 60_000);

  it("both owners verify when their same-episode points sit outside the dedupe radius", async () => {
    await truncateCatalogPool(pool);
    await seedWorkWithPoint("100", "aaa", 1, 139.6, 36.1);
    await seedWorkWithPoint("200", "bbb", 1, 139.9, 36.4);
    const verified = await verifyLaunchWorksMerged(query, ["100", "200"]);
    expect(verified).toEqual(new Set(["100", "200"]));
  }, 60_000);

  it("a work whose own duplicate lost to its other point still verifies", async () => {
    await truncateCatalogPool(pool);
    // Two rows of the SAME work in one episode cluster: the merge drops the
    // later id but the work keeps its first — within-work duplication is a
    // cleanup, never a loss of the work.
    await seedWorkWithPoint("100", "aaa", 1, 139.6, 36.1);
    await pool.query(
      "INSERT INTO points (id, bangumi_id, name, episode, location)"
      + " VALUES ('zzz', '100', 'gate', 1, ST_SetSRID(ST_MakePoint(139.60001, 36.10001), 4326)::geography)",
    );
    const verified = await verifyLaunchWorksMerged(query, ["100"]);
    expect(verified).toEqual(new Set(["100"]));
  }, 60_000);
});

databaseDescribe("merged-away points leave zero dangling references in the export", () => {
  it("a duplicate point's provenance and media rows are pruned from the activated snapshot", async () => {
    await truncateCatalogPool(pool);
    await seedWorkWithPoint("100", "aaa", 1, 139.6, 36.1);
    await seedWorkWithPoint("200", "z-extra", 1, 139.60001, 36.10001);
    // The duplicate point's own evidence: a point-scope provenance row and a
    // media asset — both must vanish from the export with their point.
    await pool.query(
      "INSERT INTO catalog_provenance (scope, entity_id, work_id, source) VALUES ('point', 'z-extra', '200', 'anitabi')",
    );
    await pool.query(
      "INSERT INTO catalog_provenance (scope, entity_id, work_id, source) VALUES ('point', 'aaa', '100', 'anitabi')",
    );
    await pool.query(
      "INSERT INTO media_assets (point_id, r2_key, content_hash, tombstoned) VALUES ('z-extra', 'points/z-extra', $1, false)",
      ["aa".repeat(32)],
    );
    await pool.query(
      "INSERT INTO media_assets (point_id, r2_key, content_hash, tombstoned) VALUES ('aaa', 'points/aaa', $1, false)",
      ["bb".repeat(32)],
    );

    const objectStore = inMemoryObjectStore();
    const result = await publishSnapshot(
      { query, store: objectStore.store },
      { sourceRunId: "daily-2026-12-28", createdAt: "2026-12-28T06:00:00Z" },
    );
    expect(result.status).toBe("published");

    const points = await activeRows(objectStore.store, "points");
    expect(points.map((row) => row.id)).toEqual(["aaa"]);
    const provenance = await activeRows(objectStore.store, "provenance");
    expect(provenance.filter((row) => row.entityId === "z-extra")).toEqual([]);
    expect(provenance.some((row) => row.entityId === "aaa")).toBe(true);
    const media = await activeRows(objectStore.store, "media");
    expect(media.map((row) => row.pointId)).toEqual(["aaa"]);
  }, 120_000);
});
