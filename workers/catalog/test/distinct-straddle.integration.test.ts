/**
 * Integration regression for the reservation's exact egress boundary (r5
 * fix): the distinct-work reservation must fire IMMEDIATELY BEFORE the
 * Anitabi egress request, after the Bangumi subject fetch. The r4 shape
 * reserved before the subject fetch, so a subject fetch straddling UTC
 * midnight charged YESTERDAY's ledger while the points request hit the
 * egress service TODAY — leaving today's ledger blind to capacity the
 * upstream really spent.
 *
 * The injected clock crosses midnight inside the subject fetch: the work
 * starts at 23:59:55, the subject answers after 00:00:05, and only then
 * does the reservation fire — immediately before the points request.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { distinctReservation, listLedgerWorkIds, dailyReserveNeeded } from "../src/ingest/daily-distinct";
import { ingestRunWork } from "../src/ingest/run-ingest";
import { Budget } from "../src/ingest/budgets";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import { stubEgressSigningKey } from "./egress-stub";
import type pg from "pg";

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

/** The straddling pass wired end to end: crossing clock inside the subject fetch, per-call day resolution. */
function straddlingPass() {
  const clock = straddlingClock();
  stubFetch((url) => {
    if (url.includes("/v0/subjects/")) {
      clock.crossMidnight();
      return jsonResponse({ name: "Straddling Work" });
    }
    if (url.includes("/anitabi/points/")) return relayedResponse([]);
    throw new Error(`unexpected upstream url: ${url}`);
  });
  return distinctReservation(query, {
    nowMs: clock.nowMs,
    reserveFloor: (dayKey) => dailyReserveNeeded(query, dayKey),
  });
}

/** One work's ingest through the run machinery under the pass's reservation. */
async function ingestStraddled(workId: string, reserveWork: ReturnType<typeof distinctReservation>): Promise<string> {
  const outcome = await ingestRunWork(query, workId, "daily-" + DAY_TWO, new Budget({ workLimit: 20, requestLimit: 80 }), {
    egressSigningKey: stubEgressSigningKey(),
    reserveWork,
  });
  return outcome.outcome;
}

/**
 * The r5 regression end to end: the reservation must fire IMMEDIATELY BEFORE
 * the Anitabi egress request, after the subject fetch — so a subject fetch
 * straddling UTC midnight charges the day the egress call lands in. The r4
 * shape reserved before the subject fetch and charged yesterday, leaving
 * today's ledger blind to capacity the egress service really spent today.
 */
databaseDescribe("a subject fetch straddling UTC midnight", () => {
  it("charges the post-midnight egress request to the NEW day's ledger", async () => {
    await seedDailyRows();
    // The injected clock crosses midnight INSIDE the subject fetch: the work
    // starts at 23:59:55, the subject answers after 00:00:05, and only then
    // does the reservation fire — immediately before the points request.
    const reserveWork = straddlingPass();
    expect(await ingestStraddled("777001", reserveWork)).toBe("empty");
    // The assertion is the LEDGER: the charge belongs to 2026-12-29, the day
    // the egress request landed in, and day one's row stays empty.
    expect((await listLedgerWorkIds(query, DAY_ONE)).size).toBe(0);
    expect(await listLedgerWorkIds(query, DAY_TWO)).toEqual(new Set(["777001"]));
  }, 60_000);

  it("a post-midnight admission obeys the NEW day's own reserve, denying what it cannot afford", async () => {
    await seedDailyRows();
    // Day two owes 25 works of its budget: a midnight-crossing batch may
    // spend at most 10 of the new day's slots, not the opening day's state.
    const reserveWork = straddlingPass();
    for (let index = 0; index < 10; index += 1) {
      expect(await ingestStraddled(String(770000 + index), reserveWork)).toBe("empty");
    }
    expect(await ingestStraddled("770099", reserveWork)).toBe("exhausted");
    expect((await listLedgerWorkIds(query, DAY_TWO)).size).toBe(10);
  }, 60_000);
});
