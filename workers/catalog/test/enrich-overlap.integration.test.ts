import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { enrichWork } from "../src/enrich/enrich";
import { saveRawAnitabi, saveRawBangumi } from "../src/ingest/raw-store";
import { enrichedRows } from "./enriched-rows";
import { LUCKY_STAR_ROWS, RAW_ANITABI, RAW_BANGUMI } from "./fixtures/lucky-star-enrich";
import {
  databaseDescribe,
  openPlanePrisma,
  openPlaneSeams,
  truncateCatalogPool,
  type PlanePrisma,
  type PlaneSeams,
} from "./integration-db";

/**
 * `enrichWork` under two overlapping first publishes of one work,
 * against the committed Prisma chain's schema cloned into the suite database:
 * both publishes commit, and the catalog holds exactly the rows one publish
 * writes.
 *
 * A publish's first write is the `bangumi` upsert. At READ COMMITTED the second
 * publish waits on that key until the first commits. The `cluster_version` swap
 * that used to end each publish ran after that wait, so it was never what kept
 * two publishes apart; this file passed with the swap and passes without it.
 *
 * The publishes run on two runtimes, as two Worker requests do. One runtime is
 * one Postgres session (`postgresServerless().connect` opens one client, and
 * the driver queues each transaction behind the last), so two publishes on one
 * seam would only run one after the other. They overlap by construction rather
 * than by timing: a third session holds the work's key, an uncommitted insert of
 * the same `bangumi` id, and rolls it back once both publishes wait on a lock.
 */

const WORK = "lucky-star";

let pool: pg.Pool;
let seams: PlaneSeams;
let second: PlanePrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  second = await openPlanePrisma();
  pool = seams.pool;
  await truncateCatalogPool(pool);
  await saveRawBangumi(seams.query, WORK, RAW_BANGUMI);
  await saveRawAnitabi(seams.query, WORK, RAW_ANITABI);
}, 120_000);

afterAll(async () => {
  await second.dispose();
  await seams.dispose();
});

/** How many sessions in this database are waiting on a lock. */
async function lockWaiters(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
  );
  return rows[0]?.n ?? 0;
}

async function awaitLockWaiters(count: number): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if ((await lockWaiters()) >= count) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`fewer than ${String(count)} sessions ever waited on the work's key`);
}

/**
 * Start `publishes` while a third session holds the work's `bangumi` key, let
 * the key go once both wait on it, and settle them. The holder's connection is
 * destroyed rather than returned, so a failed wait never leaves its
 * transaction open on the pool.
 */
async function overlapOnKey(publishes: () => Promise<unknown>[]): Promise<PromiseSettledResult<unknown>[]> {
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("INSERT INTO bangumi (id, title) VALUES ($1, 'key holder')", [WORK]);
    const settled = Promise.allSettled(publishes());
    await awaitLockWaiters(2);
    await holder.query("ROLLBACK");
    return await settled;
  } finally {
    holder.release(true);
  }
}

databaseDescribe("enrichWork under two overlapping publishes of one work", () => {
  it("both commit, and the catalog holds the rows one publish writes", async () => {
    const settled = await overlapOnKey(() => [enrichWork(seams.query, WORK), enrichWork(second.query, WORK)]);

    expect(settled).toMatchObject([{ status: "fulfilled" }, { status: "fulfilled" }]);
    expect(await enrichedRows(pool, WORK)).toEqual(LUCKY_STAR_ROWS);
  });
});

databaseDescribe("two works whose point ids share a suffix but not their full id", () => {
  it("coexist and each keeps its own ownership", async () => {
    await truncateCatalogPool(pool);
    await seedRaw(seams.query, "work-a", "Work A", [{ id: "a-shared-tail", name: "A spot", geo: [35, 139] }]);
    await seedRaw(seams.query, "work-b", "Work B", [{ id: "b-shared-tail", name: "B spot", geo: [36, 140] }]);

    await enrichWork(seams.query, "work-a");
    await enrichWork(seams.query, "work-b");

    const { rows: points } = await pool.query<{ id: string; bangumi_id: string; name: string }>(
      "SELECT id, bangumi_id, name FROM points ORDER BY id",
    );
    expect(points).toEqual([
      { id: "a-shared-tail", bangumi_id: "work-a", name: "A spot" },
      { id: "b-shared-tail", bangumi_id: "work-b", name: "B spot" },
    ]);
    const { rows: provenance } = await pool.query<{ scope: string; entity_id: string; work_id: string }>(
      "SELECT scope, entity_id, work_id FROM catalog_provenance ORDER BY scope, entity_id",
    );
    expect(provenance).toEqual([
      { scope: "point", entity_id: "a-shared-tail", work_id: "work-a" },
      { scope: "point", entity_id: "b-shared-tail", work_id: "work-b" },
      { scope: "work", entity_id: "work-a", work_id: "work-a" },
      { scope: "work", entity_id: "work-b", work_id: "work-b" },
    ]);
    const { rows: aliases } = await pool.query<{ bangumi_id: string; alias: string }>(
      "SELECT bangumi_id, alias FROM aliases ORDER BY bangumi_id",
    );
    expect(aliases).toEqual([
      { bangumi_id: "work-a", alias: "Work A" },
      { bangumi_id: "work-b", alias: "Work B" },
    ]);
  });
});

/** Seed one work's raw subject and raw points, the raw zone enrich reads. */
async function seedRaw(query: PlaneSeams["query"], workId: string, title: string, points: unknown[]): Promise<void> {
  await saveRawBangumi(query, workId, { name: title });
  await saveRawAnitabi(query, workId, points);
}
