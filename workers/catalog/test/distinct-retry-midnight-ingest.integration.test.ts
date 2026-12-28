/**
 * Integration regression for the per-attempt distinct-work admission across
 * Anitabi retries (r7 fix 2) through the service-binding ingest path
 * (`catalogIngestBangumi`), on disposable Postgres:
 *
 * The pipeline's own admission covers Attempt 0 (that is `admitOrRelease`,
 * the r5 boundary); the retry loop's per-attempt closure skips it and
 * reserves only the RETRIES — so a backoff crossing UTC midnight charges the
 * retry to the day it actually arrives in. A retry-time denial or ledger
 * outage releases the claim back to `pending` exactly like an attempt-zero
 * one: no negative cache, no alarm, drainable immediately.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { catalogIngestBangumi } from "../src/ingest/ingest-bangumi";
import { distinctReservation, listLedgerWorkIds } from "../src/ingest/daily-distinct";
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
const BEFORE_MIDNIGHT = Date.parse("2026-12-28T23:59:59.500Z");
const AFTER_MIDNIGHT = Date.parse("2026-12-29T00:00:00.500Z");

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

/** A clock that starts just before midnight and crosses it inside the first backoff sleep. */
function midnightClock() {
  let nowMs = BEFORE_MIDNIGHT;
  return {
    now: () => nowMs,
    sleep: (ms: number) => {
      nowMs += ms + 500;
      if (nowMs < AFTER_MIDNIGHT) nowMs = AFTER_MIDNIGHT;
      return Promise.resolve();
    },
    jitterMs: (ms: number) => ms,
    baseDelayMs: 400,
  };
}

/** Seed a UTC day's ledger completely full. */
async function fillLedger(dayKey: string): Promise<void> {
  const keys = Object.fromEntries(Array.from({ length: 35 }, (_, index) => ["full-" + String(index), 1]));
  await pool.query(
    "INSERT INTO catalog_runs (run_id, status, published_versions) VALUES ($1, 'ledger', $2::jsonb) ON CONFLICT (run_id) DO UPDATE SET published_versions = $2::jsonb",
    ["distinct-" + dayKey, JSON.stringify(keys)],
  );
}

/** The ingest_jobs row's shape for one work. */
async function jobRow(workId: string): Promise<{ status: string; error_code: string | null; negative_cached_until: string | null }> {
  const { rows } = await pool.query<{ status: string; error_code: string | null; negative_cached_until: string | null }>(
    "SELECT status, error_code, negative_cached_until FROM ingest_jobs WHERE work_id = $1",
    [workId],
  );
  return rows[0] ?? { status: "absent", error_code: null, negative_cached_until: null };
}

/** A relayed upstream failure: the upstream's own 503 under the service's relay marker. */
function relayedFailure(): Response {
  return new Response(JSON.stringify({ error: "upstream down" }), {
    status: 503,
    headers: { "content-type": "application/json", "x-egress-response": "relayed-upstream" },
  });
}

/**
 * The upstream where the first points attempt fails — a relayed 503 or a
 * transport rejection — and the retry answers empty. Every request is
 * tallied in `requested` so the zero-day-two-traffic assertions count.
 */
function retryingUpstream(requested: string[], kind: "relayed" | "transport"): void {
  let failed = false;
  stubFetch((url) => {
    requested.push(url);
    if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work" });
    if (!url.includes("/anitabi/points/")) throw new Error(`unexpected upstream url: ${url}`);
    if (failed) return relayedResponse([]);
    failed = true;
    if (kind === "transport") throw new Error("network down");
    return relayedFailure();
  });
}

/** One work's ingest across midnight, the injected clock driving both retry timing and day resolution. */
async function ingestAcrossMidnight(workId: string, kind: "relayed" | "transport"): Promise<{ status: string; egress: number }> {
  const requested: string[] = [];
  retryingUpstream(requested, kind);
  const clock = midnightClock();
  const ingest = catalogIngestBangumi(query, stubEgressSigningKey());
  const result = await ingest.ingest(workId, {
    reserveWork: distinctReservation(query, { nowMs: clock.now, reserveFloor: 0 }),
    retry: { sleep: clock.sleep, now: clock.now, jitterMs: (ms) => ms, baseDelayMs: 400 },
  });
  return { status: result.status, egress: requested.filter((url) => url.includes("/anitabi/points/")).length };
}

databaseDescribe("a midnight-crossing anitabi retry through the service binding — relayed failure", () => {
  it("an admitted retry charges BOTH days' ledgers and the ingest reports its empty result", async () => {
    await truncateCatalogPool(pool);
    const result = await ingestAcrossMidnight("880001", "relayed");
    expect(result).toEqual({ status: "empty", egress: 2 });
    expect(await listLedgerWorkIds(query, DAY_ONE)).toEqual(new Set(["880001"]));
    expect(await listLedgerWorkIds(query, DAY_TWO)).toEqual(new Set(["880001"]));
  }, 60_000);

  it("a denied retry sends zero day-two egress requests and releases the claim to pending with no negative cache", async () => {
    await truncateCatalogPool(pool);
    await fillLedger(DAY_TWO);
    const result = await ingestAcrossMidnight("880002", "relayed");
    // One egress request total — the day-one attempt — and the denial ends
    // the loop with the exact deferral an attempt-zero denial produces.
    expect(result).toEqual({ status: "in_progress", egress: 1 });
    expect(await listLedgerWorkIds(query, DAY_ONE)).toEqual(new Set(["880002"]));
    expect((await listLedgerWorkIds(query, DAY_TWO)).has("880002")).toBe(false);
    const row = await jobRow("880002");
    expect(row.status).toBe("pending");
    expect(row.error_code).toBeNull();
    expect(row.negative_cached_until).toBeNull();
  }, 60_000);
});

databaseDescribe("a midnight-crossing anitabi retry through the service binding — transport failure", () => {
  it("an admitted retry after a transport rejection charges BOTH days' ledgers", async () => {
    await truncateCatalogPool(pool);
    const result = await ingestAcrossMidnight("880003", "transport");
    expect(result).toEqual({ status: "empty", egress: 2 });
    expect(await listLedgerWorkIds(query, DAY_ONE)).toEqual(new Set(["880003"]));
    expect(await listLedgerWorkIds(query, DAY_TWO)).toEqual(new Set(["880003"]));
  }, 60_000);

  it("a denied retry after a transport rejection releases the claim to pending with no negative cache", async () => {
    await truncateCatalogPool(pool);
    await fillLedger(DAY_TWO);
    const result = await ingestAcrossMidnight("880004", "transport");
    expect(result).toEqual({ status: "in_progress", egress: 1 });
    const row = await jobRow("880004");
    expect(row.status).toBe("pending");
    expect(row.error_code).toBeNull();
    expect(row.negative_cached_until).toBeNull();
  }, 60_000);

  it("a retry-time reservation failure releases the claim and propagates the exact original error", async () => {
    await truncateCatalogPool(pool);
    const requested: string[] = [];
    retryingUpstream(requested, "transport");
    const clock = midnightClock();
    const outage = new Error("ledger connection reset");
    let invocations = 0;
    const ingest = catalogIngestBangumi(query, stubEgressSigningKey());
    // Invocation one is the pipeline's own attempt-zero admission; the retry
    // closure passes RETRIES through, so the second invocation is the one
    // that fails.
    await expect(
      ingest.ingest("880005", {
        reserveWork: () => {
          invocations += 1;
          return invocations === 1 ? Promise.resolve("admitted" as const) : Promise.reject(outage);
        },
        retry: { sleep: clock.sleep, now: clock.now, jitterMs: (ms) => ms, baseDelayMs: 400 },
      }),
    ).rejects.toBe(outage);
    expect(requested.filter((url) => url.includes("/anitabi/points/"))).toHaveLength(1);
    const row = await jobRow("880005");
    expect(row.status).toBe("pending");
    expect(row.error_code).toBeNull();
    expect(row.negative_cached_until).toBeNull();
  }, 60_000);
});
