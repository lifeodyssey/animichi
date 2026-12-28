import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { enrichWork } from "../src/enrich/enrich";
import { saveRawAnitabi } from "../src/ingest/raw-store";
import { enrichedRows, type EnrichedRows } from "./enriched-rows";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import {
  CLAIMANT_POINT,
  CLAIMANT_WORK,
  OWNER_POINT,
  OWNER_WORK,
  SHARED,
  aliasesOf,
  assertOwnerIntact,
  catalogCounts,
  countRows,
  dailyIngest,
  evidenceCounts,
  normalIngest,
  ownerRows,
  pipelineReason,
  pointSnapshot,
  provenanceOf,
  rawPoint,
  seedWork,
} from "./point-owner-fixtures";

/**
 * SUT: point ownership across two works against the committed Prisma chain's
 * schema. A point id belongs to the work that first published it: a second
 * work claiming the same complete id is refused inside enrich's transaction,
 * its whole work is rolled back, and the owner's point, provenance and aliases
 * stay as they were. Raw payloads and history written before enrich stay as
 * evidence, and the failed work records no completion marker.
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

databaseDescribe("point ownership under a second work claiming the same complete point id", () => {
  it("rejects the claimant and rolls its whole work back, leaving the owner's rows untouched", async () => {
    await seedWork(seams.query, OWNER_WORK, "Owner Work", [OWNER_POINT]);
    await expect(enrichWork(seams.query, OWNER_WORK)).resolves.toEqual({ pointCount: 1 });
    const before = await ownerRows(pool);

    await seedWork(seams.query, CLAIMANT_WORK, "Claimant Work", [CLAIMANT_POINT]);
    const conflict = await enrichWork(seams.query, CLAIMANT_WORK).then(
      () => null,
      (error: unknown) => error,
    );

    expect(conflict).toBeInstanceOf(Error);
    expect((conflict as Error).message).toMatch(/ownership conflict/i);
    expect((conflict as Error).message).toContain(SHARED);
    await assertOwnerIntact(pool, before);
  });

  it("normal ingest reports a failed job with no completion marker and keeps raw as evidence", async () => {
    await seedWork(seams.query, OWNER_WORK, "Owner Work", [OWNER_POINT]);
    await enrichWork(seams.query, OWNER_WORK);
    const before = await ownerRows(pool);

    const result = await normalIngest(seams.query, CLAIMANT_WORK, "Claimant Work", [CLAIMANT_POINT]);

    expect(result).toMatchObject({
      status: "failed",
      reason: `Point ownership conflict for point ${SHARED}: expected bangumi_id ${CLAIMANT_WORK}, found ${OWNER_WORK}`,
    });
    const { rows: jobs } = await pool.query<{ status: string }>(
      "SELECT status FROM ingest_jobs WHERE work_id = $1", [CLAIMANT_WORK],
    );
    expect(jobs).toEqual([{ status: "failed" }]);
    expect(await evidenceCounts(pool, CLAIMANT_WORK)).toEqual({ rawBangumi: 1, rawAnitabi: 1, history: 0 });
    await assertOwnerIntact(pool, before);
  });
});

databaseDescribe("point ownership when the claimant arrives through the daily run", () => {
  it("reports a pipeline failure, keeps raw/history, and leaves the owner intact", async () => {
    await seedWork(seams.query, OWNER_WORK, "Owner Work", [OWNER_POINT]);
    await enrichWork(seams.query, OWNER_WORK);
    const before = await ownerRows(pool);

    const outcome = await dailyIngest(seams.query, CLAIMANT_WORK, [CLAIMANT_POINT]);

    expect(outcome).toMatchObject({ outcome: "pipelineFailed", stage: "enrich" });
    expect(pipelineReason(outcome)).toMatch(/ownership conflict/i);
    expect(await evidenceCounts(pool, CLAIMANT_WORK)).toEqual({ rawBangumi: 1, rawAnitabi: 1, history: 2 });
    await assertOwnerIntact(pool, before);
  });
});

databaseDescribe("point ownership on a same-owner re-run", () => {
  it("is idempotent, and same-owner updates keep the owner", async () => {
    await seedWork(seams.query, OWNER_WORK, "Owner Work", [OWNER_POINT]);
    await enrichWork(seams.query, OWNER_WORK);
    const first: EnrichedRows = await enrichedRows(pool, OWNER_WORK);
    const firstProvenance = await provenanceOf(pool, OWNER_WORK);

    await enrichWork(seams.query, OWNER_WORK);
    expect(await enrichedRows(pool, OWNER_WORK)).toEqual(first);
    expect(await provenanceOf(pool, OWNER_WORK)).toEqual(firstProvenance);

    const changed = rawPoint(
      SHARED, "Owner spot updated", 35.1, 139.1, "https://img/owner-v2.jpg", "Owner origin", "https://owner.example",
    );
    await saveRawAnitabi(seams.query, OWNER_WORK, [changed]);
    await expect(enrichWork(seams.query, OWNER_WORK)).resolves.toEqual({ pointCount: 1 });

    expect(await pointSnapshot(pool, SHARED)).toMatchObject({
      id: SHARED, bangumi_id: OWNER_WORK, name: "Owner spot updated", image: "https://img/owner-v2.jpg",
    });
    expect((await provenanceOf(pool, OWNER_WORK)).map((row) => [row.scope, row.entity_id, row.work_id])).toEqual([
      ["point", SHARED, OWNER_WORK],
      ["work", OWNER_WORK, OWNER_WORK],
    ]);
    expect(await countRows(pool, "points", "bangumi_id", OWNER_WORK)).toBe(1);
    expect(await catalogCounts(pool, CLAIMANT_WORK)).toEqual({ bangumi: 0, points: 0, aliases: 0, provenance: 0 });
    expect(await aliasesOf(pool, OWNER_WORK)).toEqual(first.aliases);
  });
});
