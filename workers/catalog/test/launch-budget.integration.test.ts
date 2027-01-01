import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { readLaunchUsage, reserveLaunchWorkAttempt } from "../src/ingest/launch-budget";
import { LAUNCH_BATCH_A, launchRunId } from "../src/ingest/launch-works";
import { runLaunchBatch } from "../src/scheduled/launch-batch";
import { databaseDescribe, openPlaneSeams, truncateCatalogPool, type PlaneSeams } from "./integration-db";
import { stubFetch } from "./integration-upstream-stubs";

vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class { constructor(readonly ctx: unknown, readonly env: unknown) {} } }));

const DAY = "2026-12-28";
const NEXT = "2026-12-29";
const RUN = launchRunId(DAY, "a");
const EPOCH = Date.parse(`${DAY}T08:17Z`);
let first: PlaneSeams;
let second: PlaneSeams;

beforeAll(async () => {
  first = await openPlaneSeams();
  second = await openPlaneSeams();
}, 120_000);
afterAll(async () => { await Promise.all([first.dispose(), second.dispose()]); });
beforeEach(async () => { await truncateCatalogPool(first.pool); });

async function spent(count: number) {
  const keys = Object.fromEntries(Array.from({ length: count }, (_, index) => [String(index), 1]));
  await first.pool.query("insert into catalog_runs (run_id, status, published_versions) values ($1,'ledger',$2)", [`launch-usage-${DAY}`, keys]);
}

databaseDescribe("launch work reservations", () => {
  it("serializes the 28th and 29th attempts across connections, then resets at midnight", async () => {
    await spent(27);
    const answers = await Promise.all([
      reserveLaunchWorkAttempt(first.query, DAY, "259", RUN),
      reserveLaunchWorkAttempt(second.query, DAY, "485", RUN),
    ]);
    expect(answers.sort()).toEqual(["admitted", "denied"]);
    expect(await readLaunchUsage(first.query, DAY)).toBe(28);
    expect(await reserveLaunchWorkAttempt(second.query, NEXT, "485", RUN)).toBe("admitted");
    expect(await readLaunchUsage(first.query, NEXT)).toBe(1);
  });

  it("counts retries once, counts a second run again and ignores distinct ledger keys", async () => {
    await first.pool.query("insert into catalog_runs (run_id,status,published_versions) values ($1,'ledger',$2)", [`distinct-${DAY}`, { other: 1 }]);
    expect(await readLaunchUsage(first.query, DAY)).toBe(0);
    for (const id of [RUN, RUN, RUN + "-r2"]) {
      expect(await reserveLaunchWorkAttempt(first.query, DAY, "259", id)).toBe("admitted");
    }
    expect(await readLaunchUsage(first.query, DAY)).toBe(2);
  });

});

databaseDescribe("launch budget enforcement", () => {
  it("seeds legacy rows once, including unrecorded starts and larger recorded consumption", async () => {
    await first.pool.query(`insert into catalog_runs (run_id,status,budget_used) values
      ($1,'running',null), ($2,'failed','{"workUsed":1}'), ($3,'partial','{"workUsed":8}'),
      ($4,'complete',null), ($5,'complete',null)`, [RUN, RUN + "-r2", launchRunId(DAY, "b"), launchRunId(NEXT, "c"), RUN + "-r02"]);
    const fetch = vi.fn(() => new Response(null, { status: 429 }));
    stubFetch(fetch);
    const runId = launchRunId(DAY, "c");
    const launch = () => runLaunchBatch(first.query, runId, LAUNCH_BATCH_A, {}, EPOCH);
    expect(await launch()).toMatchObject({ attempted: 0, reason: "daily_attempt_budget_insufficient", budgetRemaining: 6 });
    expect(await readLaunchUsage(first.query, DAY)).toBe(22);
    expect(await reserveLaunchWorkAttempt(second.query, DAY, "259", runId)).toBe("admitted");
    expect(await launch()).toMatchObject({ attempted: 0, reason: "daily_attempt_budget_insufficient", budgetRemaining: 5 });
    expect(await readLaunchUsage(first.query, DAY)).toBe(23);
    expect((await first.pool.query("select run_id from catalog_runs where run_id=$1", [runId])).rows).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses the final work allowance and stops without fabricating a failed work for the denied one", async () => {
    await spent(26);
    let calls = 0;
    stubFetch(() => {
      calls += 1;
      return new Response(null, { status: 404 });
    });
    const nowMs = vi.fn(() => EPOCH);
    const later = Date.parse(`${NEXT}T00:00Z`);
    nowMs.mockReturnValueOnce(EPOCH).mockReturnValueOnce(later);
    await second.pool.query("insert into catalog_runs (run_id,status,published_versions) select $1,'ledger',jsonb_object_agg(i,1) from generate_series(1,28) i", [`launch-usage-${NEXT}`]);
    const result = await runLaunchBatch(first.query, RUN, ["259", "485"], {}, EPOCH, nowMs);
    expect(result).toMatchObject({ attempted: 1, failed: 1, reason: "daily_attempt_budget" });
    expect(calls).toBe(1);
    expect(await readLaunchUsage(first.query, DAY)).toBe(27);
    const rows = await first.pool.query("select jsonb_array_length(failures) as failures from catalog_runs where run_id=$1", [RUN]);
    expect(rows.rows).toEqual([{ failures: 1 }]);
  });
});
