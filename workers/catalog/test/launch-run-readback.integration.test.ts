/**
 * Integration suite for the batch-C run readback's plan
 * (`latestLaunchRunPlan` in `src/scheduled/launch-batch.ts`) over the committed
 * schema: which run ids the database admits as the publication key, how a tie
 * on the start stamp breaks, and that the query — not the readback — narrows
 * the launch history to the one row it answers. No upstream is involved: the
 * rows are seeded directly, as a crashed or replayed delivery would leave them.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { CatalogPrisma } from "../src/db/prisma";
import { readLatestLaunchRun } from "../src/scheduled/launch-batch";
import { databaseDescribe, openPlaneSeams, truncateCatalogPool, type PlaneSeams } from "./integration-db";
import type pg from "pg";

let seams: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
}, 120_000);

afterAll(async () => {
  await seams.dispose();
});

/** One seeded run row: its id, and the start stamp the readback orders by. */
type SeededRun = readonly [runId: string, startedAt: string];

/** Replace the launch history with exactly `runs`, as the deliveries' own rows would stand. */
async function seedRuns(runs: readonly SeededRun[]): Promise<void> {
  await truncateCatalogPool(pool);
  for (const [runId, startedAt] of runs) {
    await pool.query(
      "INSERT INTO catalog_runs (run_id, status, started_at) VALUES ($1, 'complete', $2::timestamptz)",
      [runId, startedAt],
    );
  }
}

databaseDescribe("the batch-C run readback's plan", () => {
  it("breaks a tie on the start stamp by attempt number, so the tenth attempt outranks the ninth", async () => {
    await seedRuns([
      ["launch-2026-12-28-c", "2026-12-28 12:17:00+00"],
      ["launch-2026-12-28-c-r9", "2026-12-28 12:17:00+00"],
      ["launch-2026-12-28-c-r10", "2026-12-28 12:17:00+00"],
    ]);
    expect((await readLatestLaunchRun(query))?.runId).toBe("launch-2026-12-28-c-r10");
  }, 60_000);

  it("admits only the keys parseLaunchRunId accepts, whatever their start stamp", async () => {
    await seedRuns([
      ["launch-2026-12-28-c-r2", "2026-12-28 12:17:00+00"],
      ["launch-2026-12-29-c-r02", "2026-12-29 12:17:00+00"],
      ["launch-2026-12-29-c-r1", "2026-12-29 13:17:00+00"],
      ["launch-2026-12-30-a", "2026-12-30 08:17:00+00"],
      ["launch-2026-12-30-c-", "2026-12-30 09:17:00+00"],
    ]);
    expect((await readLatestLaunchRun(query))?.runId).toBe("launch-2026-12-28-c-r2");
  }, 60_000);

  it("answers the newest start stamp, and one row only — the query narrows the history", async () => {
    await seedRuns([
      ["launch-2026-12-27-c", "2026-12-27 12:17:00+00"],
      ["launch-2026-12-28-c-r2", "2026-12-28 12:17:00+00"],
      ["launch-2026-12-29-c-r3", "2026-12-29 12:17:00+00"],
      ["launch-2026-12-30-a", "2026-12-30 08:17:00+00"],
    ]);
    let answered = 0;
    const counting: CatalogPrisma = {
      ...query,
      executor: {
        query: async <Row>(plan: SqlOrmPlan<Row>): Promise<readonly Row[]> => {
          const rows = await query.executor.query(plan);
          answered += rows.length;
          return rows;
        },
      },
    };
    expect((await readLatestLaunchRun(counting))?.runId).toBe("launch-2026-12-29-c-r3");
    expect(answered).toBe(1);
  }, 60_000);
});
