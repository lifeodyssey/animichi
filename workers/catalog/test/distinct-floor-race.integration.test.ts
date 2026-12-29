/**
 * Integration regressions for the distinct-work ledger's full-floor behavior
 * (r3 items 2 and 3) against disposable Postgres:
 *
 *   - `reserveFloor` spans [0, 35] inclusive: at floor 35 the conditional
 *     UPDATE re-admits already-counted ids CLEANLY (the key-existence half of
 *     the OR) while refusing every new id — including on an empty ledger,
 *     where the row opens empty and stays empty;
 *   - end to end through the default scheduled handler: with 100/101 already
 *     counted and a `running` daily row (reserve = full cap), a TTL pass
 *     refreshes them with zero errors while a drain pass denies the new work
 *     102 cleanly;
 *   - the first-of-day race is gone: the row is created empty via
 *     INSERT ON CONFLICT DO NOTHING before the conditional UPDATE, so two
     concurrent first reservations on independent connections both admit.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import {
  EGRESS_DISTINCT_WORKS_PER_UTC_DAY,
  listLedgerWorkIds,
  reserveDistinctWork,
} from "../src/ingest/daily-distinct";
import { createScheduledHandler } from "../src/scheduled/ingest-schedule";
import { TTL_REFRESH_CRON } from "../src/cron-config";
import {
  databaseDescribe,
  openPlanePrisma,
  openPlaneSeams,
  planeDatabaseUrl,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import { stubEgressSigningKey } from "./egress-stub";
import type pg from "pg";

// Exercise the default scheduled dependencies in a normal-mode build.
vi.mock(import("../src/scheduled/launch-catalog"), async (load) => ({
  ...await load(), LAUNCH_RELEASE_MODE: "normal" as const,
}));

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

// The suite's one pinned UTC day: freezing ONLY `Date` (never the timers
// Testcontainers and the Prisma driver need) keeps the ledger keys,
// the seeded rows and the assertions on one instant — computing the day at
// module load against a live clock is a midnight-boundary flake.
const FROZEN_INSTANT = "2026-12-28T12:00:00.000Z";
const DAY = FROZEN_INSTANT.slice(0, 10);
let seams: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(FROZEN_INSTANT));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await seams.dispose();
});

/** Seed the day's ledger with the given ids already counted, plus a running daily row. */
async function seedFullReserveDay(ids: readonly string[]): Promise<void> {
  const keys = Object.fromEntries(ids.map((id) => [id, 1]));
  await pool.query(
    "INSERT INTO catalog_runs (run_id, status, published_versions) VALUES ($1, 'ledger', $2::jsonb)",
    ["distinct-" + DAY, JSON.stringify(keys)],
  );
  await pool.query(
    "INSERT INTO catalog_runs (run_id, status, budget_used) VALUES ($1, 'running', $2::jsonb)",
    ["daily-" + DAY, JSON.stringify({ workUsed: 0, requestUsed: 0 })],
  );
}

databaseDescribe("the full-floor reservation", () => {
  it("at floor 35 an already-counted id re-admits and a new id denies, both cleanly", async () => {
    await truncateCatalogPool(pool);
    await seedFullReserveDay(["100", "101"]);
    expect(await reserveDistinctWork(query, DAY, "100", EGRESS_DISTINCT_WORKS_PER_UTC_DAY)).toBe("admitted");
    expect(await reserveDistinctWork(query, DAY, "102", EGRESS_DISTINCT_WORKS_PER_UTC_DAY)).toBe("denied");
    expect((await listLedgerWorkIds(query, DAY)).size).toBe(2);
  }, 60_000);

  it("at floor 35 a new id on an EMPTY ledger denies without being written", async () => {
    await truncateCatalogPool(pool);
    expect(await reserveDistinctWork(query, DAY, "102", EGRESS_DISTINCT_WORKS_PER_UTC_DAY)).toBe("denied");
    // The row exists (created empty) but carries no key: nothing was smuggled in.
    expect((await listLedgerWorkIds(query, DAY)).size).toBe(0);
    expect(await reserveDistinctWork(query, DAY, "103", EGRESS_DISTINCT_WORKS_PER_UTC_DAY - 1)).toBe("admitted");
  }, 60_000);

  it("a floor above the cap still throws — the boundary is inclusive, not unbounded", async () => {
    await truncateCatalogPool(pool);
    await expect(reserveDistinctWork(query, DAY, "102", EGRESS_DISTINCT_WORKS_PER_UTC_DAY + 1)).rejects.toThrow(/reserveFloor/);
  }, 60_000);
});

databaseDescribe("the default handler at full reserve", () => {
  it("TTL refreshes the counted works with zero errors and the drain denies the new work cleanly", async () => {
    await truncateCatalogPool(pool);
    await seedFullReserveDay(["100", "101"]);
    // The two counted works exist with stale raw rows; a new work sits in the drain queue.
    for (const id of ["100", "101"]) {
      await pool.query("INSERT INTO bangumi (id, title) VALUES ($1, $2)", [id, "work " + id]);
      await pool.query(
        "INSERT INTO raw_anitabi (work_id, payload, fetched_at) VALUES ($1, '{}'::jsonb, now() - interval '2 days')",
        [id],
      );
    }
    await pool.query("INSERT INTO ingest_jobs (work_id, status) VALUES ('102', 'pending')");

    let errors = 0;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => { errors += 1; });
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work", eps: 12 });
      if (url.includes("/anitabi/points/")) {
        const id = url.split("/anitabi/points/")[1] ?? "";
        return relayedResponse([{ id: "pt-" + id, name: "gate", lat: 36.1, lng: 139.6, ep: 1, s: 30 }]);
      }
      throw new Error(`unexpected upstream url: ${url}`);
    });

    await createScheduledHandler()({
      cron: TTL_REFRESH_CRON,
    }, { DATABASE_URL: planeDatabaseUrl(), ENVIRONMENT: "production", INGEST_SIGNING_KEY: stubEgressSigningKey() });

    // Already-counted works refreshed cleanly; the new work never fetched.
    expect(errors).toBe(0);
    const { rows: raws } = await pool.query<{ work_id: string }>(
      "SELECT work_id FROM raw_anitabi WHERE work_id IN ('100', '101', '102') AND fetched_at > now() - interval '1 hour'",
    );
    expect(raws.map((row) => row.work_id).sort()).toEqual(["100", "101"]);
    expect((await listLedgerWorkIds(query, DAY)).has("102")).toBe(false);
    errorSpy.mockRestore();
  }, 180_000);
});

databaseDescribe("the first-of-day creation race", () => {
  it("two concurrent first reservations on independent connections both admit", async () => {
    await truncateCatalogPool(pool);
    const second = await openPlanePrisma();
    try {
      const [first, other] = await Promise.all([
        reserveDistinctWork(query, DAY, "100", 0),
        reserveDistinctWork(second.query, DAY, "101", 0),
      ]);
      expect(first).toBe("admitted");
      expect(other).toBe("admitted");
      expect(await listLedgerWorkIds(query, DAY)).toEqual(new Set(["100", "101"]));
    } finally {
      await second.dispose();
    }
  }, 60_000);

  it("a same-id race across connections resolves to one key and two clean admissions", async () => {
    await truncateCatalogPool(pool);
    const second = await openPlanePrisma();
    try {
      const outcomes = await Promise.all([
        reserveDistinctWork(query, DAY, "100", 0),
        reserveDistinctWork(second.query, DAY, "100", 0),
      ]);
      expect(outcomes).toEqual(["admitted", "admitted"]);
      expect((await listLedgerWorkIds(query, DAY)).size).toBe(1);
    } finally {
      await second.dispose();
    }
  }, 60_000);
});
