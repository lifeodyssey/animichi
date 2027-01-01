/**
 * Integration suite for the launch batch's ledger accounting
 * (`runLaunchBatch` in `src/scheduled/launch-batch.ts`): a persistent subject
 * failure must report its own seven attempts and a failed row, and must leave
 * the run's published-version ledger empty — read from the row the batch
 * actually claimed, so an empty answer cannot stand in for a zero.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { LAUNCH_BATCH_A, launchRunId } from "../src/ingest/launch-works";
import { runLaunchBatch } from "../src/scheduled/launch-catalog";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import { stubFetch } from "./integration-upstream-stubs";
import { stubEgressSigningKey } from "./egress-stub";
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

const DAY = "2026-12-28";
const RUN_A = launchRunId(DAY, "a");
const EPOCH = Date.UTC(2026, 11, 28, 8, 17);

let seams: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
}, 120_000);

afterAll(async () => {
  await seams.dispose();
});

const upstream = { egressSigningKey: stubEgressSigningKey() };

databaseDescribe("the launch batch's subject-failure accounting", () => {
  it("persistent Bangumi 503s report seven failed works, a failed row, and zero ledger slots", async () => {
    await truncateCatalogPool(pool);
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) {
        return new Response(JSON.stringify({ error: "downstream" }), { status: 503, headers: { "content-type": "application/json" } });
      }
      throw new Error(`the egress must never be called: ${url}`);
    });
    // A subject failure never reaches the boundary: the ledger stays empty
    // while the batch's own accounting still records the attempt.
    let reservations = 0;
    const countingUpstream = {
      ...upstream,
      reserveWork: () => {
        reservations += 1;
        return Promise.resolve("admitted" as const);
      },
    };
    const result = await runLaunchBatch(query, RUN_A, LAUNCH_BATCH_A, countingUpstream, EPOCH);

    // One work attempted, failed — never the zeroed shape of a no-op slot,
    // which is what an unaccounted subject failure collapsed to before.
    expect(result).toMatchObject({ reason: "work_failures", attempted: 7, ingested: 0, skipped: 0, failed: 7, claimed: true });
    const { rows } = await pool.query("SELECT status FROM catalog_runs WHERE run_id = $1", [RUN_A]);
    expect((rows as { status: string }[])[0]?.status).toBe("failed");
    expect(reservations).toBe(0);
    // The ledger is read from the row THIS batch claimed: a query for any other
    // run id answers no row at all, and its zero would say nothing about the
    // ledger — so the row's presence is asserted before its count.
    const ledger = await pool.query<{ n: number }>(
      "SELECT coalesce((SELECT count(*) FROM jsonb_object_keys(published_versions)), 0)::int AS n FROM catalog_runs WHERE run_id = $1",
      [RUN_A],
    );
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0]?.n).toBe(0);
  }, 60_000);
});
