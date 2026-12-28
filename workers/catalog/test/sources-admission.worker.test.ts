/**
 * SUT: the per-attempt distinct-work admission inside `fetchAnitabiPoints`'s
 * retry loop (`src/ingest/upstream-call.ts` `attemptOnce`).
 *
 * The egress service charges its own per-day ledger at the moment each
 * request ARRIVES, so the catalog's reservation runs inside the loop,
 * immediately before the request leaves — never once outside it. A denial
 * ends the loop on the spot with zero egress traffic on that attempt
 * (`DistinctAdmissionDeniedError` is not retryable), and a reservation that
 * itself throws propagates as `DistinctReservationError` carrying the exact
 * original error, equally without a retry.
 */
import { describe, expect, it, vi } from "vitest";
import { fetchAnitabiPoints, type FetchLike } from "../src/ingest/sources";
import { DistinctAdmissionDeniedError, DistinctReservationError } from "../src/ingest/daily-distinct";
import { fakeSleep, mockFetchSequence } from "./mock-fetch-sequence";
import { lenientEgressFetch, stubEgressSigningKey } from "./egress-stub";

/** The knobs every call here shares: the lenient egress wrapper and a fake sleeper. */
function knobs(fetch: FetchLike, sleep: (ms: number) => Promise<void>) {
  return {
    fetchImpl: lenientEgressFetch(fetch),
    egressSigningKey: stubEgressSigningKey(),
    retry: { sleep, jitterMs: (ms: number) => ms, baseDelayMs: 400 },
  };
}

describe("the per-attempt distinct-work admission — the attempts themselves", () => {
  it("reserves before EVERY attempt, including the first", async () => {
    const { sleep } = fakeSleep();
    const { fetch, callCount } = mockFetchSequence([{ status: 200, body: { points: [{ id: "p1" }] } }]);
    const reserveWork = vi.fn().mockResolvedValue("admitted");
    const points = await fetchAnitabiPoints("3302", { ...knobs(fetch, sleep), reserveWork });
    expect(points).toHaveLength(1);
    expect(reserveWork).toHaveBeenCalledTimes(1);
    expect(reserveWork).toHaveBeenCalledWith("3302");
    expect(callCount()).toBe(1);
  });

  it("a denial on the FIRST attempt sends zero egress requests and never retries", async () => {
    const { sleep, waits } = fakeSleep();
    const { fetch, callCount } = mockFetchSequence([{ status: 200, body: { points: [{ id: "p1" }] } }]);
    const reserveWork = vi.fn().mockResolvedValue("denied");
    await expect(fetchAnitabiPoints("3302", { ...knobs(fetch, sleep), reserveWork })).rejects.toBeInstanceOf(
      DistinctAdmissionDeniedError,
    );
    expect(callCount()).toBe(0);
    expect(waits).toEqual([]);
  });

});

describe("the per-attempt distinct-work admission — denials and failures", () => {
  it("a denial on a retry sends no further egress request and never retries again", async () => {
    // Attempt 0: admitted, relayed 503. The retry re-consults the ledger —
    // perhaps a new UTC day with no room — and the denial ends everything:
    // exactly one egress request total, no second attempt, no more sleeping.
    const { sleep, waits } = fakeSleep();
    const { fetch, callCount } = mockFetchSequence([
      { status: 503, body: null },
      { status: 200, body: { points: [{ id: "p1" }] } },
    ]);
    const reserveWork = vi.fn().mockResolvedValueOnce("admitted").mockResolvedValue("denied");
    await expect(fetchAnitabiPoints("3302", { ...knobs(fetch, sleep), reserveWork })).rejects.toBeInstanceOf(
      DistinctAdmissionDeniedError,
    );
    expect(callCount()).toBe(1);
    expect(reserveWork).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([400]);
  });

  it("an admitted retry sends its request normally — same-day re-admission costs nothing extra", async () => {
    const { sleep, waits } = fakeSleep();
    const { fetch, callCount } = mockFetchSequence([
      { status: 503, body: null },
      { status: 200, body: { points: [{ id: "p1" }] } },
    ]);
    const reserveWork = vi.fn().mockResolvedValue("admitted");
    const points = await fetchAnitabiPoints("3302", { ...knobs(fetch, sleep), reserveWork });
    expect(points).toHaveLength(1);
    expect(callCount()).toBe(2);
    expect(reserveWork).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([400]);
  });

  it("a throwing reservation surfaces as DistinctReservationError with the exact original error, unretried", async () => {
    const { sleep, waits } = fakeSleep();
    const { fetch, callCount } = mockFetchSequence([{ status: 200, body: { points: [{ id: "p1" }] } }]);
    const ledgerOutage = new Error("ledger connection reset");
    const reserveWork = vi.fn().mockRejectedValue(ledgerOutage);
    const caught = await fetchAnitabiPoints("3302", { ...knobs(fetch, sleep), reserveWork }).catch((err: unknown) => err);
    expect(caught).toBeInstanceOf(DistinctReservationError);
    expect((caught as DistinctReservationError).cause).toBe(ledgerOutage);
    expect(callCount()).toBe(0);
    expect(waits).toEqual([]);
  });

  it("a bangumi-shaped call never consults the reservation — only the egress boundary counts", async () => {
    const { sleep } = fakeSleep();
    const { fetch, callCount } = mockFetchSequence([{ status: 200, body: { points: [{ id: "p1" }] } }]);
    const reserveWork = vi.fn().mockResolvedValue("admitted");
    // The reservation is present on the config but the fetcher is bangumi:
    // it is not an egress request, so no admission ever runs for it.
    const { fetchBangumiSubject } = await import("../src/ingest/sources");
    await fetchBangumiSubject("3302", { ...knobs(fetch, sleep), reserveWork });
    expect(reserveWork).not.toHaveBeenCalled();
    expect(callCount()).toBe(1);
  });
});
