import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { LAUNCH_BATCH_A, LAUNCH_WORK_IDS, launchRunId } from "../src/ingest/launch-works";
import { productionLaunchDependencies, runLaunchSlotPass, runManualLaunchAttempt } from "../src/scheduled/launch-catalog";
import { databaseDescribe, openPlaneSeams, truncateCatalogPool, type PlaneSeams } from "./integration-db";
import { readLaunchUsage, reserveLaunchWorkAttempt } from "../src/ingest/launch-budget";
import { readActivation } from "../src/settlement/settle";
import { healthyUpstream } from "./settlement-launch-fixture";
import { stubEgressSigningKey } from "./egress-stub";
import { stubFetch } from "./integration-upstream-stubs";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class { constructor(readonly ctx: unknown, readonly env: unknown) {} } }));
const DAY = "2026-12-28";
const RUN = launchRunId(DAY, "a");
const EPOCH = Date.parse(`${DAY}T08:17Z`);
const command = { mode: "launch-first-fill", utcDay: DAY, slot: "a", environment: "production", expectedAttempt: 1 } as const;
const deps = { ...productionLaunchDependencies(), nowMs: () => EPOCH, verifyWorks: () => Promise.resolve(new Set<string>()) };
const fetch = vi.fn(() => new Response(null, { status: 429 }));
let first: PlaneSeams;
let second: PlaneSeams;

beforeAll(async () => {
  first = await openPlaneSeams();
  second = await openPlaneSeams();
}, 120_000);
afterAll(async () => { await Promise.all([first.dispose(), second.dispose()]); });
beforeEach(async () => {
  await truncateCatalogPool(first.pool);
  fetch.mockClear();
  stubFetch(fetch);
});

async function prior(status: string, ageMinutes = 0) {
  await first.pool.query("insert into catalog_runs (run_id,status,started_at) values ($1,$2,now()-make_interval(mins => $3))", [RUN, status, ageMinutes]);
}

function manual(expectedAttempt: number, connection = first) {
  return runManualLaunchAttempt(connection.query, null, {}, deps, { ...command, expectedAttempt });
}

async function history() {
  return (await first.pool.query<{ run_id: string; status: string }>("select run_id,status from catalog_runs where run_id like 'launch-2%' order by run_id")).rows;
}

databaseDescribe("launch attempt allocation", () => {
  it("shares the unsuffixed claim between a skipped-slot manual #1 and cron", async () => {
    const results = await Promise.all([runLaunchSlotPass(first.query, null, {}, deps), manual(1, second)]);
    expect(results.map((result) => result.attempted).sort()).toEqual([0, 1]);
    expect(results.map((result) => result.reason)).toContain("already_claimed");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await history()).toEqual([{ run_id: RUN, status: "failed" }]);
  });

  it.each(["failed", "partial"])("allows one manual -r2 after %s and fences duplicate deliveries", async (status) => {
    await prior(status);
    const results = await Promise.all([manual(2), manual(2, second)]);
    expect(results.map((result) => result.reason)).toContain("already_claimed");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await history()).toEqual([{ run_id: RUN, status }, { run_id: RUN + "-r2", status: "failed" }]);
    expect(await manual(3)).toMatchObject({ reason: "manual_attempt_limit" });
  });

  it.each([["running", "prior_attempt_running"], ["complete", "already_complete"]])("preserves a %s predecessor", async (status, reason) => {
    await prior(status);
    expect(await manual(2)).toMatchObject({ reason });
    expect(await history()).toEqual([{ run_id: RUN, status }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("seals stale running history with a reclaim entry before executing -r2", async () => {
    await prior("running", 16);
    expect(await manual(2)).toMatchObject({ claimed: true, runId: RUN + "-r2", attempted: 1, reclaimed: true });
    const row = await first.pool.query("select status,failures from catalog_runs where run_id=$1", [RUN]);
    expect(row.rows).toEqual([{ status: "failed", failures: [{ stage: "reclaim", reason: "stale-reclaimed" }] }]);
  });

  it("refuses a gap and never increments a replayed number", async () => {
    expect(await manual(2)).toMatchObject({ reason: "attempt_not_next" });
    expect(await manual(1)).toMatchObject({ claimed: true, runId: RUN });
    expect(await manual(1)).toMatchObject({ reason: "already_claimed" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

});

databaseDescribe("manual launch recovery", () => {
  it("allows a skipped B only after A verifies, even hours later", async () => {
    const late = { ...deps, nowMs: () => EPOCH + 5 * 3_600_000 };
    const recover = (ids: readonly string[]) => runManualLaunchAttempt(first.query, null, {},
      { ...late, verifyWorks: () => Promise.resolve(new Set(ids)) }, { ...command, slot: "b" });
    expect(await recover([])).toMatchObject({ reason: "prior_batch_incomplete" });
    expect(await history()).toEqual([]);
    expect(await recover(LAUNCH_BATCH_A)).toMatchObject({ claimed: true, runId: launchRunId(DAY, "b") });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("recovers a full failed A, then B and C and publishes at exactly 28 attempts", async () => {
    const { store } = inMemoryObjectStore();
    const key = { egressSigningKey: stubEgressSigningKey() };
    const production = { ...productionLaunchDependencies(), nowMs: () => EPOCH };
    stubFetch(() => new Response(null, { status: 404 }));
    expect(await runLaunchSlotPass(first.query, store, key, production)).toMatchObject({ attempted: 7, failed: 7 });
    healthyUpstream();
    const late = { ...production, nowMs: () => EPOCH + 5 * 3_600_000 };
    const recover = (slot: "a" | "b" | "c", expectedAttempt: number) =>
      runManualLaunchAttempt(first.query, store, key, late, { ...command, slot, expectedAttempt });
    expect(await recover("a", 2)).toMatchObject({ runId: RUN + "-r2", ingested: 7 });
    expect(await recover("b", 1)).toMatchObject({ runId: launchRunId(DAY, "b"), ingested: 7 });
    expect(await recover("c", 1)).toMatchObject({ runId: launchRunId(DAY, "c"), ingested: 7 });
    expect(await readLaunchUsage(first.query, DAY)).toBe(28);
    expect(await reserveLaunchWorkAttempt(first.query, DAY, "259", RUN + "-r3")).toBe("denied");
    expect(await readActivation(store, launchRunId(DAY, "c"))).toMatchObject({ activated: true });
    expect(await history()).toHaveLength(4);
  }, 120_000);
});

databaseDescribe("publication at the launch ceiling", () => {
  it("refuses manual work at capacity but replays publication before both complete and budget gates", async () => {
    await prior("complete");
    await first.pool.query("insert into catalog_runs (run_id,status,published_versions) select $1,'ledger',jsonb_object_agg(i,1) from generate_series(1,28) i", [`launch-usage-${DAY}`]);
    const ready = { ...deps, nowMs: () => EPOCH + 5 * 3_600_000, verifyWorks: () => Promise.resolve(new Set(LAUNCH_BATCH_A)) };
    const blocked = await runManualLaunchAttempt(first.query, null, {}, ready, { ...command, slot: "b" });
    expect(blocked).toMatchObject({ reason: "daily_attempt_budget_insufficient", attempted: 0 });
    const publish = vi.fn(() => Promise.resolve({ status: "invalid" as const, reason: "gate" }));
    const whole = { ...deps, verifyWorks: () => Promise.resolve(new Set(LAUNCH_WORK_IDS)), publish,
      readFinalRun: () => Promise.resolve({ runId: launchRunId(DAY, "c"), startedAt: new Date(EPOCH).toISOString() }) };
    const result = await runManualLaunchAttempt(first.query, inMemoryObjectStore().store, {}, whole, { ...command, expectedAttempt: 2 });
    expect(result).toMatchObject({ outcome: "publish_only", attempted: 0 });
    expect(publish).toHaveBeenCalledOnce();
    expect(await history()).toEqual([{ run_id: RUN, status: "complete" }]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
