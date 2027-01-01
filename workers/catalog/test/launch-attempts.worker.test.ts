import { afterEach, describe, expect, it, vi } from "vitest";
import { claimLaunchAttempt } from "../src/ingest/launch-attempts";
import { readLaunchUsage, reserveLaunchWorkAttempt } from "../src/ingest/launch-budget";
import { runLaunchBatch } from "../src/scheduled/launch-batch";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { stubFetch } from "./integration-upstream-stubs";

const day = "2026-12-28";
const run = `launch-${day}-a`;
const retry = `${run}-r2`;
const ledger = [{ run_id: `launch-usage-${day}` }];
const usage = [{ published_versions: {} }];
const claim = [{ run_id: retry, started_at: `${day}T09:17:00Z`, failures: [], published_versions: {} }];
const prior = (status: string) => [{ run_id: run, status, budget_used: null }];
const epoch = Date.parse(`${day}T09:17:00Z`);
afterEach(() => { vi.unstubAllGlobals(); });

describe("claimLaunchAttempt", () => {
  it.each([
    [run, prior("failed"), "already_claimed"],
    [retry, [], "attempt_not_next"],
    [retry, prior("complete"), "already_complete"],
    [retry, prior("running"), "prior_attempt_running"],
    [run + "-r3", prior("failed"), "manual_attempt_limit"],
    [retry, [...prior("failed"), { run_id: retry, status: "running", budget_used: null }], "already_claimed"],
  ] as const)("declines %s with %j", async (runId, history, reason) => {
    const db = fakeCatalogPrisma([], ledger, history, usage, [], prior("running"));
    expect(await claimLaunchAttempt(db, runId, 1)).toMatchObject({ reason });
  });

  it("rejects a concurrent completion discovered after a zero-row stale mark", async () => {
    const db = fakeCatalogPrisma([], ledger, prior("running"), usage, [], prior("complete"));
    expect(await claimLaunchAttempt(db, retry, 1)).toMatchObject({ reason: "already_complete" });
  });

  it("seeds only valid legacy keys and refuses a partial budget", async () => {
    const rows = [...prior("failed"), { run_id: run + "-r01", status: "failed" },
      { run_id: `launch-${day}-b`, status: "complete", budget_used: { workUsed: 15 } }];
    const db = fakeCatalogPrisma(ledger, ledger, rows, []);
    expect(await claimLaunchAttempt(db, retry, 7)).toMatchObject({ reason: "daily_attempt_budget_insufficient", budgetRemaining: 6 });
  });

  it("fails closed on a missing lock", async () => {
    await expect(claimLaunchAttempt(fakeCatalogPrisma([], []), run, 1)).rejects.toThrow(/ledger/);
  });

  it("passes the stale successor its only lease", async () => {
    const db = fakeCatalogPrisma([], ledger, prior("running"), usage, prior("failed"), claim);
    expect(await claimLaunchAttempt(db, retry, 1)).toMatchObject({ reclaimed: true, claim: { lease: { atMs: epoch } } });
  });
});

describe("launch work admission", () => {
  it("reads empty and nonempty usage", async () => {
    const db = fakeCatalogPrisma([], [{ published_versions: { a: 1, b: 1 } }]);
    expect(await readLaunchUsage(db, day)).toBe(0);
    expect(await readLaunchUsage(db, day)).toBe(2);
  });

  it("initializes a new reservation day when the run crosses midnight", async () => {
    const db = fakeCatalogPrisma([], ledger, ledger, [], ledger);
    expect(await reserveLaunchWorkAttempt(db, day, "259", run)).toBe("admitted");
  });

  it("stops before fetch when the day fills after preflight", async () => {
    const fetch = vi.fn(() => new Response(null, { status: 429 }));
    stubFetch(fetch);
    const db = fakeCatalogPrisma([], ledger, prior("partial"), usage, claim, [], [], ledger, [], usage, [], claim);
    const result = await runLaunchBatch(db, retry, ["259"], {}, epoch);
    expect(result).toMatchObject({ reason: "daily_attempt_budget", attempted: 0, failed: 0 });
    expect(fetch).not.toHaveBeenCalled();
  });
});
