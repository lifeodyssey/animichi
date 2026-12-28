import pg from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { enrichWork } from "../src/enrich/enrich";
import {
  databaseDescribe,
  openPlanePrisma,
  openPlaneSeams,
  truncateCatalogPool,
  type PlanePrisma,
  type PlaneSeams,
} from "./integration-db";
import { withHeldTransaction } from "./postgres-lock";
import {
  CLAIMANT_POINT,
  CLAIMANT_WORK,
  OWNER_POINT,
  OWNER_WORK,
  SHARED,
  assertOwnerIntact,
  ownerRows,
  seedWork,
} from "./point-owner-fixtures";

/**
 * Two works claiming the same complete point id concurrently: a third session
 * holds the owner's point row locked while both publishes queue on it, then
 * releases them. The owner's upsert matches its owner and commits; the
 * claimant's upsert returns the owner's bangumi_id and rolls its whole work
 * back.
 */

let pool: pg.Pool;
let seams: PlaneSeams;
let second: PlanePrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  second = await openPlanePrisma();
  pool = seams.pool;
}, 120_000);

afterAll(async () => {
  await second.dispose();
  await seams.dispose();
});

beforeEach(async () => {
  await truncateCatalogPool(pool);
});

databaseDescribe("point ownership under concurrent claims on the same complete point id", () => {
  it("serializes them: the owner succeeds, the claimant rolls back", async () => {
    await seedWork(seams.query, OWNER_WORK, "Owner Work", [OWNER_POINT]);
    await seedWork(seams.query, CLAIMANT_WORK, "Claimant Work", [CLAIMANT_POINT]);
    await enrichWork(seams.query, OWNER_WORK);
    const before = await ownerRows(pool);

    const results = await withHeldTransaction(
      pool,
      async (holder) => { await holder.query("SELECT 1 FROM points WHERE id = $1 FOR UPDATE", [SHARED]); },
      () => Promise.allSettled([enrichWork(seams.query, OWNER_WORK), enrichWork(second.query, CLAIMANT_WORK)]),
      2,
    );

    expect(results[0]).toMatchObject({ status: "fulfilled", value: { pointCount: 1 } });
    expect(results[1].status).toBe("rejected");
    const rejection = results[1] as PromiseRejectedResult;
    expect(String(rejection.reason)).toMatch(/ownership conflict/i);
    await assertOwnerIntact(pool, before);
  });
});
