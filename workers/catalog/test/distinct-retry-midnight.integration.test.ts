/**
 * Integration regression for the per-attempt distinct-work admission across
 * Anitabi retries (r7 fix 2) through the run-ingest path, on disposable
 * Postgres:
 *
 * The egress service charges its per-day ledger when each request ARRIVES, so
 * a retry whose backoff crosses UTC midnight must be reserved against — and
 * charged to — the NEW day. The r6 shape reserved once outside the retry
 * loop: a retried request spent day-two capacity unrecorded and unchecked.
 *
 * The clock advance happens inside the injected retry sleeper: attempt 0 runs
 * just before midnight, the backoff sleep carries time across it, and the
 * retry's admission is the test's whole subject.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { ingestRunWork } from "../src/ingest/run-ingest";
import { Budget } from "../src/ingest/budgets";
import { distinctReservation, listLedgerWorkIds } from "../src/ingest/daily-distinct";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import { stubEgressSigningKey } from "./egress-stub";
import { BEFORE_MIDNIGHT, DAY_ONE, DAY_TWO, fillLedger, midnightClock, retryingUpstream } from "./distinct-retry-midnight-fixtures";
import type pg from "pg";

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

/** One work's ingest through the run machinery, the injected clock driving both retry timing and day resolution. */
async function ingestAcrossMidnight(
  workId: string,
  budget: Budget,
  upstream: { reserveDayTwoFull?: boolean } = {},
): Promise<string> {
  const requested: string[] = [];
  retryingUpstream(requested);
  const clock = midnightClock();
  const reserveWork = distinctReservation(query, { nowMs: clock.now, reserveFloor: 0 });
  if (upstream.reserveDayTwoFull === true) await fillLedger(pool, DAY_TWO);
  const outcome = await ingestRunWork(query, workId, "daily-" + DAY_TWO, budget, {
    egressSigningKey: stubEgressSigningKey(),
    reserveWork,
    retry: { sleep: clock.sleep, now: clock.now, jitterMs: (ms) => ms, baseDelayMs: 400 },
  });
  return outcome.outcome + "|" + String(requested.filter((url) => url.includes("/anitabi/points/")).length);
}

/**
 * One work's ingest entirely inside day one: the retry backoff never crosses
 * midnight. The reservation invocations are counted through a probe wrapping
 * the real ledger closure — the per-attempt regression's own evidence, since
 * the pre-loop reservation consulted it exactly once no matter how often the
 * egress was hit.
 */
async function ingestWithinDayOne(workId: string): Promise<{ outcome: string; reservations: number }> {
  const nowMs = BEFORE_MIDNIGHT - 60_000;
  const requested: string[] = [];
  retryingUpstream(requested);
  const inner = distinctReservation(query, { nowMs: () => nowMs, reserveFloor: 0 });
  let reservations = 0;
  const outcome = await ingestRunWork(query, workId, "daily-" + DAY_ONE, new Budget({ workLimit: 35, requestLimit: 400 }), {
    egressSigningKey: stubEgressSigningKey(),
    reserveWork: (bangumiId) => {
      reservations += 1;
      return inner(bangumiId);
    },
    retry: { sleep: () => Promise.resolve(), now: () => nowMs, jitterMs: (ms) => ms, baseDelayMs: 400 },
  });
  return { outcome: outcome.outcome, reservations };
}

/** Day two holds only its fillers — the denied work never touched it — while day one keeps the attempt. */
async function expectDayTwoUntouched(workId: string): Promise<void> {
  expect(await listLedgerWorkIds(query, DAY_ONE)).toEqual(new Set([workId]));
  expect((await listLedgerWorkIds(query, DAY_TWO)).size).toBe(35);
  expect((await listLedgerWorkIds(query, DAY_TWO)).has(workId)).toBe(false);
}

databaseDescribe("a midnight-crossing anitabi retry through run-ingest", () => {
  it("an admitted retry charges BOTH days' ledgers — day one for the attempt, day two for the retry", async () => {
    await truncateCatalogPool(pool);
    const outcome = await ingestAcrossMidnight("770001", new Budget({ workLimit: 35, requestLimit: 400 }));
    expect(outcome).toBe("empty|2");
    expect(await listLedgerWorkIds(query, DAY_ONE)).toEqual(new Set(["770001"]));
    expect(await listLedgerWorkIds(query, DAY_TWO)).toEqual(new Set(["770001"]));
  }, 60_000);

  it("a denied retry sends zero day-two egress requests, leaves day two untouched, and keeps attempt zero's spend", async () => {
    await truncateCatalogPool(pool);
    const budget = new Budget({ workLimit: 35, requestLimit: 400 });
    const outcome = await ingestAcrossMidnight("770002", budget, { reserveDayTwoFull: true });
    // One egress request total — the day-one attempt — and none on day two.
    expect(outcome).toBe("exhausted|1");
    expect(budget.usage().workUsed).toBe(1);
    expect(budget.usage().requestUsed).toBe(2);
    await expectDayTwoUntouched("770002");
  }, 60_000);

});

databaseDescribe("a midnight-crossing anitabi retry through run-ingest — the ledger's own rules", () => {
  it("a same-day retry re-admits the already-counted id unconditionally — zero extra slots", async () => {
    await truncateCatalogPool(pool);
    await fillLedger(pool, DAY_ONE);
    // Same-day: the backoff sleeps inside day one — no midnight crossing —
    // so both attempts resolve to the same ledger, which is already full.
    // The work itself is INSIDE the full ledger: re-admission is the
    // unconditional already-counted path, and the retry never spends extra.
    await pool.query(
      "UPDATE catalog_runs SET published_versions = published_versions || jsonb_build_object('770003'::text, 1) WHERE run_id = $1",
      ["distinct-" + DAY_ONE],
    );
    const result = await ingestWithinDayOne("770003");
    expect(result.outcome).toBe("empty");
    // BOTH attempts consulted the ledger: the retry's admission is per-attempt,
    // not the once-before-everything shape. Re-admission of the counted id is
    // what makes that second consultation free.
    expect(result.reservations).toBe(2);
    // Day one's ledger is exactly the 35 fillers plus this work — 36 keys,
    // unchanged across BOTH attempts: the already-counted id never takes a
    // second slot. Day two's row never even came into existence for it.
    expect((await listLedgerWorkIds(query, DAY_ONE)).size).toBe(36);
    expect((await listLedgerWorkIds(query, DAY_TWO)).size).toBe(0);
  }, 60_000);

  it("a retry-time reservation failure propagates the exact original error with no further attempt", async () => {
    await truncateCatalogPool(pool);
    const requested: string[] = [];
    retryingUpstream(requested);
    const clock = midnightClock();
    const outage = new Error("ledger connection reset");
    let invocations = 0;
    const outcome = await ingestRunWork(query, "770004", "daily-" + DAY_TWO, new Budget({ workLimit: 35, requestLimit: 400 }), {
      egressSigningKey: stubEgressSigningKey(),
      reserveWork: () => {
        invocations += 1;
        return invocations === 1 ? Promise.resolve("admitted" as const) : Promise.reject(outage);
      },
      retry: { sleep: clock.sleep, now: clock.now, jitterMs: (ms) => ms, baseDelayMs: 400 },
    }).then(
      (result) => ({ caught: null as unknown, result }),
      (err: unknown) => ({ caught: err, result: null as unknown }),
    );
    expect(outcome.caught).toBe(outage);
    expect(outcome.result).toBeNull();
    expect(requested.filter((url) => url.includes("/anitabi/points/"))).toHaveLength(1);
  }, 60_000);
});
