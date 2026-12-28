import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { enrichWork } from "../src/enrich/enrich";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import {
  catalogCounts,
  countRows,
  dailyIngest,
  evidenceCounts,
  normalIngest,
  pipelineReason,
  pointSnapshot,
  provenanceOf,
  seedWork,
} from "./point-owner-fixtures";

/**
 * Point identity and zero-point guards against the committed Prisma chain's
 * schema: point-scoped provenance follows only the publishable PointRows that
 * are actually written to `points`, zero publishable points write no catalog
 * rows, and point ids are the single trimmed non-empty form in both tables.
 */

let pool: pg.Pool;
let seams: PlaneSeams;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
}, 120_000);

afterAll(async () => {
  await seams.dispose();
});

beforeEach(async () => {
  await truncateCatalogPool(pool);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

databaseDescribe("point provenance follows only the publishable points written", () => {
  it("does not let a missing-coord raw point claim provenance, and the owner reruns cleanly", async () => {
    await seedWork(seams.query, "460001", "Owner Work", [
      { id: "shared-point", name: "Owner spot", geo: [35, 139] },
    ]);
    await expect(enrichWork(seams.query, "460001")).resolves.toEqual({ pointCount: 1 });
    await pool.query("DELETE FROM catalog_provenance WHERE scope = 'point' AND entity_id = $1", ["shared-point"]);
    expect(await countRows(pool, "catalog_provenance", "entity_id", "shared-point")).toBe(0);

    const claimant = await dailyIngest(seams.query, "460002", [
      { id: "other", name: "Other spot", geo: [36, 140] },
      { id: "shared-point", name: "no geo" },
    ]);

    expect(claimant).toEqual({ outcome: "ingested" });
    expect(await pointSnapshot(pool, "shared-point")).toMatchObject({ bangumi_id: "460001" });
    expect(await pointSnapshot(pool, "other")).toMatchObject({ bangumi_id: "460002" });
    expect(await provenanceOf(pool, "460002")).toMatchObject([
      { scope: "point", entity_id: "other", work_id: "460002" },
      { scope: "work", entity_id: "460002", work_id: "460002" },
    ]);
    expect(await countRows(pool, "catalog_provenance", "entity_id", "shared-point")).toBe(0);
    expect(await evidenceCounts(pool, "460002")).toEqual({ rawBangumi: 1, rawAnitabi: 1, history: 2 });

    const rerun = await dailyIngest(seams.query, "460001", [
      { id: "shared-point", name: "Owner spot", geo: [35, 139] },
    ]);
    expect(rerun).toEqual({ outcome: "ingested" });
    expect(await provenanceOf(pool, "460001")).toMatchObject([
      { scope: "point", entity_id: "shared-point", work_id: "460001" },
      { scope: "work", entity_id: "460001", work_id: "460001" },
    ]);
  });

  it("writes no catalog rows when a non-empty answer has no publishable point", async () => {
    const ghost = await dailyIngest(seams.query, "460011", [{ id: "ghost", name: "Ghost spot" }]);

    expect(ghost).toMatchObject({ outcome: "pipelineFailed", stage: "enrich" });
    expect(pipelineReason(ghost)).toContain("1 points");
    expect(await evidenceCounts(pool, "460011")).toEqual({ rawBangumi: 1, rawAnitabi: 1, history: 2 });
    expect(await catalogCounts(pool, "460011")).toEqual({ bangumi: 0, points: 0, aliases: 0, provenance: 0 });

    const valid = await normalIngest(seams.query, "460012", "Valid Work", [
      { id: "ghost", name: "Ghost spot", geo: [35, 139] },
    ]);
    expect(valid).toEqual({ status: "ingested", pointCount: 1 });
    expect(await pointSnapshot(pool, "ghost")).toMatchObject({ bangumi_id: "460012" });
    expect(await provenanceOf(pool, "460012")).toMatchObject([
      { scope: "point", entity_id: "ghost", work_id: "460012" },
      { scope: "work", entity_id: "460012", work_id: "460012" },
    ]);
  });
});

databaseDescribe("point id normalization", () => {
  it("uses one trimmed id for points and provenance across whitespace variants", async () => {
    await seedWork(seams.query, "460021", "Trim Owner", [{ id: " x ", name: "X spot", geo: [35, 139] }]);
    await expect(enrichWork(seams.query, "460021")).resolves.toEqual({ pointCount: 1 });
    expect(await pointSnapshot(pool, "x")).toMatchObject({ id: "x", bangumi_id: "460021" });
    expect(await countRows(pool, "catalog_provenance", "entity_id", " x ")).toBe(0);
    expect(await provenanceOf(pool, "460021")).toMatchObject([
      { scope: "point", entity_id: "x", work_id: "460021" },
      { scope: "work", entity_id: "460021", work_id: "460021" },
    ]);

    const claimant = await dailyIngest(seams.query, "460022", [{ id: "x", name: "X claimant", geo: [36, 140] }]);
    expect(claimant).toMatchObject({ outcome: "pipelineFailed", stage: "enrich" });
    expect(pipelineReason(claimant)).toMatch(/ownership conflict/i);
    expect(await catalogCounts(pool, "460022")).toEqual({ bangumi: 0, points: 0, aliases: 0, provenance: 0 });
    expect(await pointSnapshot(pool, "x")).toMatchObject({ bangumi_id: "460021", name: "X spot" });
  });

  it("keeps 'foo' and ' foo ' on the same canonical point and provenance owner", async () => {
    await seedWork(seams.query, "460023", "Foo Owner", [{ id: " foo ", name: "Foo spot", geo: [35, 139] }]);
    await expect(enrichWork(seams.query, "460023")).resolves.toEqual({ pointCount: 1 });
    expect(await pointSnapshot(pool, "foo")).toMatchObject({ id: "foo", bangumi_id: "460023" });
    expect(await countRows(pool, "catalog_provenance", "entity_id", " foo ")).toBe(0);
    expect(await provenanceOf(pool, "460023")).toMatchObject([
      { scope: "point", entity_id: "foo", work_id: "460023" },
      { scope: "work", entity_id: "460023", work_id: "460023" },
    ]);

    const claimant = await dailyIngest(seams.query, "460024", [{ id: "foo", name: "Foo claimant", geo: [36, 140] }]);
    expect(claimant).toMatchObject({ outcome: "pipelineFailed", stage: "enrich" });
    expect(pipelineReason(claimant)).toMatch(/ownership conflict/i);
    expect(await catalogCounts(pool, "460024")).toEqual({ bangumi: 0, points: 0, aliases: 0, provenance: 0 });
  });
});

databaseDescribe("empty and whitespace-only point ids", () => {
  it("are ignored so two works never write or block on them", async () => {
    const first = await dailyIngest(seams.query, "460031", [
      { id: "", name: "Blank A", geo: [35, 139] },
      { id: "   ", name: "Spaces A", geo: [35.1, 139.1] },
      { id: "valid-a", name: "Valid A", geo: [35.2, 139.2] },
    ]);
    const second = await dailyIngest(seams.query, "460032", [
      { id: "", name: "Blank B", geo: [36, 140] },
      { id: "   ", name: "Spaces B", geo: [36.1, 140.1] },
      { id: "valid-b", name: "Valid B", geo: [36.2, 140.2] },
    ]);

    expect(first).toEqual({ outcome: "ingested" });
    expect(second).toEqual({ outcome: "ingested" });
    expect(await pointSnapshot(pool, "valid-a")).toMatchObject({ bangumi_id: "460031" });
    expect(await pointSnapshot(pool, "valid-b")).toMatchObject({ bangumi_id: "460032" });
    expect(await countRows(pool, "catalog_provenance", "entity_id", "")).toBe(0);
    expect(await countRows(pool, "catalog_provenance", "entity_id", "   ")).toBe(0);
    expect(await provenanceOf(pool, "460031")).toMatchObject([
      { scope: "point", entity_id: "valid-a", work_id: "460031" },
      { scope: "work", entity_id: "460031", work_id: "460031" },
    ]);
    expect(await provenanceOf(pool, "460032")).toMatchObject([
      { scope: "point", entity_id: "valid-b", work_id: "460032" },
      { scope: "work", entity_id: "460032", work_id: "460032" },
    ]);
  });
});
