/**
 * SUT: `LAUNCH_UPSTREAM_RETRY` in `src/scheduled/launch-batch.ts` — the
 * batch's narrowed retry policy over the daily run's upstream calls.
 *
 * Only 408 and 5xx retry inside one work; every other status ends the work at
 * once, including 429, which the DEFAULT policy would retry. One work is one
 * unit of budget however many transport attempts it spent.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { runLaunchBatch } from "../src/scheduled/launch-batch";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { stubFetch } from "./integration-upstream-stubs";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Slot A's firing: Monday 2026-12-28 08:17 UTC. */
const EPOCH = Date.UTC(2026, 11, 28, 8, 17);

/** The claim's answers, in the order the claimed batch's ports read them. */
function claimedQuery() {
  return fakeCatalogPrisma(
    [], [{ run_id: "ledger" }], [], [{ published_versions: {} }],
        [{ run_id: "launch-2026-12-28-a", started_at: "2026-12-28T08:17:00Z", published_versions: {}, failures: [] }],
    [{ run_id: "ledger" }], [],
    [{ run_id: "launch-2026-12-28-a" }],
  );
}

describe("the launch batch's narrowed upstream retry policy", () => {
  it("retries a 5xx answer once inside the same work", async () => {
    let calls = 0;
    stubFetch(() => {
      calls += 1;
      return new Response("upstream down", { status: 503 });
    });
    const result = await runLaunchBatch(claimedQuery(), "launch-2026-12-28-a", ["100"], {}, EPOCH);
    expect(calls).toBe(2);
    expect(result.reason).toBe("work_failures");
    expect(result).toMatchObject({ attempted: 1, ingested: 0, skipped: 0, failed: 1, claimed: true });
  });
  it("spends one request on a 429 the batch's policy refuses to retry", async () => {
    let calls = 0;
    stubFetch(() => {
      calls += 1;
      return new Response("rate limited", { status: 429 });
    });
    const result = await runLaunchBatch(claimedQuery(), "launch-2026-12-28-a", ["100"], {}, EPOCH);
    expect(calls).toBe(1);
    expect(result.reason).toBe("egress_refused");
    expect(result).toMatchObject({ attempted: 1, ingested: 0, skipped: 0, failed: 1, claimed: true });
  });
});
