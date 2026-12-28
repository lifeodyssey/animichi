/**
 * Integration regression for the per-reservation UTC day resolution (r4 fix
 * 2): the egress service keys its distinct-work ledger on its own Redis
 * `TIME` at the moment each request arrives, so a long-running pass that
 * crosses UTC midnight must charge pre-midnight works to the opening day and
 * post-midnight works to the new day — and obey the NEW day's reserve —
 * instead of spending the new day's real capacity against yesterday's stale
 * ledger row.
 *
 * The pass scenario is a `full-ingest`-style operator run: it opens at
 * 23:59:55, ingests one work, the clock crosses midnight, and the next works
 * are new-day charges.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { distinctReservation, listLedgerWorkIds } from "../src/ingest/daily-distinct";
import { dailyReserveNeeded } from "../src/ingest/daily-distinct";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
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

const DAY_ONE = "2026-12-28";
const DAY_TWO = "2026-12-29";
const BEFORE_MIDNIGHT = Date.parse("2026-12-28T23:59:55.000Z");
const AFTER_MIDNIGHT = Date.parse("2026-12-29T00:00:05.000Z");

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

/**
 * Seed the two days' daily-run rows: day one complete, day two partial with
 * ten works PUBLISHED — the reserve reads `published_versions`, never the
 * budget: ten of the day's thirty-five are settled, twenty-five still owed.
 */
async function seedDailyRows(): Promise<void> {
  await truncateCatalogPool(pool);
  await pool.query("INSERT INTO catalog_runs (run_id, status) VALUES ($1, 'complete')", ["daily-" + DAY_ONE]);
  const versions = JSON.stringify(Object.fromEntries(Array.from({ length: 10 }, (_, index) => ["settled-" + String(index), 1])));
  await pool.query(
    "INSERT INTO catalog_runs (run_id, status, published_versions, budget_used) VALUES ($1, 'partial', $2::jsonb, $3::jsonb)",
    ["daily-" + DAY_TWO, versions, JSON.stringify({ workUsed: 10, requestUsed: 20 })],
  );
}

/** A pass whose clock the test advances across UTC midnight. */
function straddlingClock() {
  let nowMs = BEFORE_MIDNIGHT;
  return {
    nowMs: () => nowMs,
    crossMidnight: () => {
      nowMs = AFTER_MIDNIGHT;
    },
  };
}

databaseDescribe("the per-reservation UTC day resolution", () => {
  it("pre-midnight works charge the opening day and post-midnight works charge the new day", async () => {
    await seedDailyRows();
    const clock = straddlingClock();
    const reserve = distinctReservation(query, {
      nowMs: clock.nowMs,
      reserveFloor: (dayKey) => dailyReserveNeeded(query, dayKey),
    });

    // Day one is complete, so its reserve is 0 — the pass's first work admits.
    expect(await reserve("w-before")).toBe("admitted");
    clock.crossMidnight();
    // Day two is partial with 25 of its 35 works still owed: 10 free slots.
    expect(await reserve("w-after")).toBe("admitted");

    expect(await listLedgerWorkIds(query, DAY_ONE)).toEqual(new Set(["w-before"]));
    expect(await listLedgerWorkIds(query, DAY_TWO)).toEqual(new Set(["w-after"]));
  }, 60_000);

  it("the new day's own reserve binds immediately after midnight", async () => {
    await seedDailyRows();
    const clock = straddlingClock();
    clock.crossMidnight();
    const reserve = distinctReservation(query, {
      nowMs: clock.nowMs,
      reserveFloor: (dayKey) => dailyReserveNeeded(query, dayKey),
    });

    // Day two owes 25 works, so exactly 10 new ids fit — the eleventh denies.
    for (const workId of Array.from({ length: 10 }, (_, index) => "n" + String(index))) {
      expect(await reserve(workId)).toBe("admitted");
    }
    expect(await reserve("overflow")).toBe("denied");
    expect((await listLedgerWorkIds(query, DAY_TWO)).size).toBe(10);
    expect((await listLedgerWorkIds(query, DAY_ONE)).size).toBe(0);
  }, 60_000);

  it("the floor resolves per day rather than capturing the opening day's state", async () => {
    // Both days complete: a closure frozen at the opening day would be
    // indistinguishable here, so instead assert the resolver is CALLED with
    // each reservation's own day key — the seam the whole fix hangs on.
    await seedDailyRows();
    const clock = straddlingClock();
    const seenDays: string[] = [];
    const reserve = distinctReservation(query, {
      nowMs: clock.nowMs,
      reserveFloor: (dayKey) => {
        seenDays.push(dayKey);
        return Promise.resolve(0);
      },
    });
    expect(await reserve("w-before")).toBe("admitted");
    clock.crossMidnight();
    expect(await reserve("w-after")).toBe("admitted");
    expect(seenDays).toEqual([DAY_ONE, DAY_TWO]);
    expect(await listLedgerWorkIds(query, DAY_ONE)).toEqual(new Set(["w-before"]));
    expect(await listLedgerWorkIds(query, DAY_TWO)).toEqual(new Set(["w-after"]));
  }, 60_000);
});
