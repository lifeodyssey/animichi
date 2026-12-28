/**
 * Integration suite for the distinct-work UTC ledger (`src/ingest/daily-distinct.ts`):
 * the atomic conditional reservation, the daily run's reserve while it remains
 * resumable, concurrent admissions serializing on the ledger row, and the
 * counted-spend invariant — an admitted-but-empty answer or a failed egress
 * fetch spends exactly one distinct slot, exactly as the egress charges it.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { EGRESS_DISTINCT_WORKS_PER_UTC_DAY, distinctReservation, listLedgerWorkIds, reserveDistinctWork } from "../src/ingest/daily-distinct";
import { readDistinctLedgerState } from "../src/ingest/ttl-admission";
import { ingestRunWork } from "../src/ingest/run-ingest";
import { Budget } from "../src/ingest/budgets";
import { databaseDescribe, openPlaneSeams, truncateCatalogPool, type PlaneSeams } from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import { stubEgressSigningKey } from "./egress-stub";
import type pg from "pg";

const DAY = "2026-12-28";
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

/** Seed the day's ledger row with `count` ids already spent. */
async function seedLedger(count: number): Promise<void> {
  const keys = Object.fromEntries(Array.from({ length: count }, (_, index) => ["spent-" + String(index), 1]));
  await pool.query(
    "INSERT INTO catalog_runs (run_id, status, published_versions) VALUES ($1, 'ledger', $2::jsonb)",
    ["distinct-" + DAY, JSON.stringify(keys)],
  );
}

/**
 * Seed the day's daily run row in a status, with `published` settled works.
 * The reserve reads `published_versions` — what the run actually delivered —
 * never `budget_used`: a failed work spends budget but settles nothing, and
 * reserving off it would under-protect the day's retries.
 */
async function seedDailyRun(status: string, published: number): Promise<void> {
  const versions = JSON.stringify(Object.fromEntries(Array.from({ length: published }, (_, index) => ["settled-" + String(index), 1])));
  await pool.query("INSERT INTO catalog_runs (run_id, status, published_versions) VALUES ($1, $2, $3::jsonb)", ["daily-" + DAY, status, versions]);
}

/** The admission status of one reservation call. */
async function admit(workId: string, reserveFloor: number): Promise<string> {
  return reserveDistinctWork(query, DAY, workId, reserveFloor);
}

databaseDescribe("the atomic distinct-work reservation", () => {
  it("admits a new id exactly once and re-admits an already counted id unconditionally", async () => {
    await truncateCatalogPool(pool);
    expect(await admit("1001", 0)).toBe("admitted");
    expect(await admit("1001", 0)).toBe("admitted");
    expect(await admit("1001", EGRESS_DISTINCT_WORKS_PER_UTC_DAY - 1)).toBe("admitted");
    expect(await listLedgerWorkIds(query, DAY)).toEqual(new Set(["1001"]));
  }, 60_000);

  it("denies a new id once the ceiling minus the reserve floor is spent, writing nothing", async () => {
    await truncateCatalogPool(pool);
    await seedLedger(EGRESS_DISTINCT_WORKS_PER_UTC_DAY - 2);
    expect(await admit("new-last", 1)).toBe("admitted");
    expect(await admit("new-over", 1)).toBe("denied");
    expect((await listLedgerWorkIds(query, DAY)).size).toBe(EGRESS_DISTINCT_WORKS_PER_UTC_DAY - 1);
  }, 60_000);

  it("serializes concurrent admissions of different new ids on the ledger row", async () => {
    await truncateCatalogPool(pool);
    await seedLedger(EGRESS_DISTINCT_WORKS_PER_UTC_DAY - 1);
    const outcomes = await Promise.all([
      admit("race-1", 0), admit("race-2", 0), admit("race-3", 0),
    ]);
    expect(outcomes.filter((outcome) => outcome === "admitted")).toHaveLength(1);
    expect((await listLedgerWorkIds(query, DAY)).size).toBe(EGRESS_DISTINCT_WORKS_PER_UTC_DAY);
  }, 60_000);

  it("creates the day's row exactly once under a first-reservation race", async () => {
    await truncateCatalogPool(pool);
    const outcomes = await Promise.all([admit("first-1", 0), admit("first-2", 0), admit("first-3", 0)]);
    expect(outcomes).toEqual(["admitted", "admitted", "admitted"]);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM catalog_runs WHERE run_id = $1", ["distinct-" + DAY]);
    expect((rows as { n: number }[])[0]?.n).toBe(1);
  }, 60_000);
});

databaseDescribe("the daily run's reserve while it remains resumable", () => {
  it("a running daily reserves the whole work cap — its spend is not settled yet", async () => {
    await truncateCatalogPool(pool);
    await seedDailyRun("running", 3);
    const state = await readDistinctLedgerState(query, DAY);
    expect(state.reserveNeeded).toBe(35);
  }, 60_000);

  it("a partial daily run reserves exactly its unspent budget — it re-claims the same day key", async () => {
    await truncateCatalogPool(pool);
    await seedDailyRun("partial", 8);
    const state = await readDistinctLedgerState(query, DAY);
    expect(state.reserveNeeded).toBe(27);
  }, 60_000);

  it("a failed daily run reserves its unspent budget, and a completed one releases everything", async () => {
    await truncateCatalogPool(pool);
    await seedDailyRun("failed", 5);
    expect((await readDistinctLedgerState(query, DAY)).reserveNeeded).toBe(30);
    await pool.query("UPDATE catalog_runs SET status = 'complete' WHERE run_id = $1", ["daily-" + DAY]);
    expect((await readDistinctLedgerState(query, DAY)).reserveNeeded).toBe(0);
  }, 60_000);

  it("the reserve drives admissions: the partial-resume regression cannot overshoot the ceiling", async () => {
    await truncateCatalogPool(pool);
    // A partial run owing 27 works, 5 ids counted: exactly 3 new admissions fit.
    await seedLedger(5);
    await seedDailyRun("partial", 8);
    const state = await readDistinctLedgerState(query, DAY);
    expect(state.reserveNeeded).toBe(27);
    for (let index = 0; index < 3; index += 1) {
      expect(await admit("ttl-new-" + String(index), state.reserveNeeded)).toBe("admitted");
    }
    expect(await admit("ttl-new-overflow", state.reserveNeeded)).toBe("denied");
  }, 60_000);
});

/** One work's real ingest through the egress stub, with the reservation wired at floor 0. */
async function ingestOne(workId: string, points: readonly unknown[]): Promise<string> {
  stubFetch((url) => {
    if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work " + workId });
    if (url.includes("/anitabi/points/")) return relayedResponse(points);
    throw new Error(`unexpected upstream url: ${url}`);
  });
  const reserveWork = distinctReservation(query, { nowMs: () => Date.parse(DAY + "T12:00:00.000Z") });
  const budget = new Budget({ workLimit: 1, requestLimit: 4 });
  const outcome = await ingestRunWork(query, workId, "daily-" + DAY, budget, {
    egressSigningKey: stubEgressSigningKey(),
    reserveWork,
  });
  return outcome.outcome;
}

databaseDescribe("the counted-spend invariant through the real ingest path", () => {
  it("an admitted-but-empty points answer still spends exactly one distinct slot", async () => {
    await truncateCatalogPool(pool);
    const outcome = await ingestOne("2001", []);
    expect(outcome).toBe("empty");
    expect(await listLedgerWorkIds(query, DAY)).toEqual(new Set(["2001"]));
  }, 60_000);

  it("a failed anitabi fetch spends the distinct slot it was admitted on", async () => {
    await truncateCatalogPool(pool);
    // The slot is spent at the egress boundary, so the failure that costs it
    // is the egress request's own: the subject answers, the points relay refuses.
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work 2002" });
      if (url.includes("/anitabi/points/")) {
        return new Response(JSON.stringify({ error: "upstream down" }), { status: 503, headers: { "content-type": "application/json" } });
      }
      throw new Error(`unexpected upstream url: ${url}`);
    });
    const reserveWork = distinctReservation(query, { nowMs: () => Date.parse(DAY + "T12:00:00.000Z") });
    const outcome = await ingestRunWork(query, "2002", "daily-" + DAY, new Budget({ workLimit: 1, requestLimit: 4 }), {
      egressSigningKey: stubEgressSigningKey(),
      reserveWork,
      retry: { attempts: 1 },
    });
    expect(outcome.outcome).toBe("fetchFailed");
    expect(await listLedgerWorkIds(query, DAY)).toEqual(new Set(["2002"]));
  }, 60_000);

  it("a denied admission sends no egress request and reads like a spent budget", async () => {
    await truncateCatalogPool(pool);
    await seedLedger(EGRESS_DISTINCT_WORKS_PER_UTC_DAY);
    const requested: string[] = [];
    stubFetch((url) => {
      requested.push(url);
      if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work 2003" });
      throw new Error("the egress must never be called: " + url);
    });
    const reserveWork = distinctReservation(query, { nowMs: () => Date.parse(DAY + "T12:00:00.000Z") });
    const outcome = await ingestRunWork(query, "2003", "daily-" + DAY, new Budget({ workLimit: 1, requestLimit: 4 }), {
      egressSigningKey: stubEgressSigningKey(),
      reserveWork,
    });
    expect(outcome.outcome).toBe("exhausted");
    // The subject fetch happens before the boundary; the denial is what
    // keeps the points request from ever leaving.
    expect(requested.filter((url) => url.includes("/anitabi/points/"))).toEqual([]);
    expect(requested.filter((url) => url.includes("/v0/subjects/"))).toHaveLength(1);
  }, 60_000);
});
