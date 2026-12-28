/**
 * The shared fixtures of the midnight-crossing retry integration suites: the
 * two UTC days the clock straddles, the clock itself, the upstream shape of
 * a retried relayed failure, and the full-ledger seed. Extracted so both
 * suites — run-ingest and the service binding — tell the same midnight story
 * without carrying it twice.
 */
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import type pg from "pg";

export const DAY_ONE = "2026-12-28";
export const DAY_TWO = "2026-12-29";
export const BEFORE_MIDNIGHT = Date.parse("2026-12-28T23:59:59.500Z");
export const AFTER_MIDNIGHT = Date.parse("2026-12-29T00:00:00.500Z");

/** A clock that starts just before midnight and crosses it inside the first backoff sleep. */
export function midnightClock() {
  let nowMs = BEFORE_MIDNIGHT;
  return {
    now: () => nowMs,
    sleep: (ms: number) => {
      nowMs += ms + 500;
      if (nowMs < AFTER_MIDNIGHT) nowMs = AFTER_MIDNIGHT;
      return Promise.resolve();
    },
  };
}

/**
 * The upstream shape of a retried relayed failure: the subject answers, the
 * points relay refuses once with a 503 and then answers — and every request
 * is tallied so the day-two traffic assertions can count exactly.
 */
export function retryingUpstream(requested: string[]): void {
  let refused = false;
  stubFetch((url) => {
    requested.push(url);
    if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work" });
    if (!url.includes("/anitabi/points/")) throw new Error(`unexpected upstream url: ${url}`);
    if (refused) return relayedResponse([]);
    refused = true;
    // A relayed upstream failure: the upstream's own 503 under the
    // service's relay marker — an unmarked answer is not the egress's.
    return new Response(JSON.stringify({ error: "upstream down" }), {
      status: 503,
      headers: { "content-type": "application/json", "x-egress-response": "relayed-upstream" },
    });
  });
}

/** Seed a UTC day's ledger completely full. */
export async function fillLedger(pool: pg.Pool, dayKey: string): Promise<void> {
  const keys = Object.fromEntries(Array.from({ length: 35 }, (_, index) => ["full-" + String(index), 1]));
  await pool.query(
    "INSERT INTO catalog_runs (run_id, status, published_versions) VALUES ($1, 'ledger', $2::jsonb) ON CONFLICT (run_id) DO UPDATE SET published_versions = $2::jsonb",
    ["distinct-" + dayKey, JSON.stringify(keys)],
  );
}
