import { beforeEach, describe, expect, it, vi } from "vitest";
import { LAUNCH_BATCH_A, LAUNCH_WORK_IDS } from "../src/ingest/launch-works";
import { productionLaunchDependencies, runLaunchSlotPass, runManualLaunchAttempt, type LaunchSlotDependencies, type ManualCommand } from "../src/scheduled/launch-catalog";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

const query = unreachableCatalogPrisma();
const epoch = Date.parse("2026-12-28T08:17Z");
const command = { mode: "launch-first-fill", utcDay: "2026-12-28", slot: "a", expectedAttempt: 1, environment: "production" } as const;
const lines: string[] = [];
const telemetry = { environment: "production" as const, sink: (line: string) => { lines.push(line); } };
const counts = { attempted: 0, ingested: 0, skipped: 0, failed: 0 };
beforeEach(() => { lines.length = 0; });

function dependencies(ids: readonly string[] = []): LaunchSlotDependencies {
  return {
    ...productionLaunchDependencies(), telemetry, nowMs: () => epoch,
    verifyWorks: () => Promise.resolve(new Set(ids)),
    runBatch: () => Promise.resolve({ ...counts, claimed: true, attempted: 7, ingested: 7 }),
    readFinalRun: () => Promise.resolve({ runId: "launch-2026-12-27-c-r2", startedAt: new Date(epoch).toISOString() }),
    publish: () => Promise.resolve({ status: "invalid", reason: "https://private/token" }),
  };
}

function event(expected: Record<string, unknown>) {
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0] ?? "")).toMatchObject({ event: "catalog_launch_slot", env: "production", ...expected });
  expect(lines.join()).not.toMatch(/private|token|https?:|postgres:|title|userId/);
}

describe("catalog_launch_slot", () => {
  it.each([
    [{ utcDay: "https://private/token" }, "utc_day_mismatch"],
    [{ expectedAttempt: 0 }, "attempt_invalid"],
    [{ expectedAttempt: 1.5 }, "attempt_invalid"],
    [{ expectedAttempt: 3 }, "manual_attempt_limit"],
    [{ slot: "b" }, "attempt_invalid"],
    [{ mode: "normal" }, "manual_not_launch_mode"],
  ] as const)("refuses invalid manual commands before verification %j", async (change, reason) => {
    const verifyWorks = vi.fn<LaunchSlotDependencies["verifyWorks"]>();
    const result = await runManualLaunchAttempt(query, null, {}, { ...dependencies(), verifyWorks }, { ...command, ...change });
    expect(result).toMatchObject({ reason, attempted: 0 });
    event({ source: "manual", reason, outcome: "refused", attempted: 0 });
    expect(verifyWorks).not.toHaveBeenCalled();
  });

});

describe("manual launch telemetry", () => {
  it("drops unsafe identities even for direct commands", async () => {
    await runManualLaunchAttempt(query, null, {}, dependencies(), { ...command, requestedBy: "private/token", workflowRunId: "x\n" });
    event({ source: "manual", requestedBy: null, workflowRunId: null });
  });

  it("records a validated actor without a workflow id", async () => {
    await runManualLaunchAttempt(query, null, {}, dependencies(), { ...command, requestedBy: "ops" });
    event({ source: "manual", requestedBy: "ops", workflowRunId: null });
  });

  it("skips a manual delivery that lost the same attempt", async () => {
    const deps = { ...dependencies(), runBatch: () => Promise.resolve({ ...counts, reason: "already_claimed" as const }) };
    await runManualLaunchAttempt(query, null, {}, deps, command);
    event({ source: "manual", outcome: "skipped", reason: "already_claimed", attempted: 0 });
  });

  it("skips manual recovery when the batch is verified", async () => {
    await runManualLaunchAttempt(query, null, {}, dependencies(LAUNCH_BATCH_A), command);
    event({ source: "manual", outcome: "skipped", reason: "nothing_missing", missing: 0, skipped: 7 });
  });

  it.each(["attempt_not_next", "prior_attempt_running", "already_complete", "daily_attempt_budget_insufficient"] as const)(
    "refuses a manual claim rejected for %s", async (reason) => {
      const deps = { ...dependencies(), runBatch: () => Promise.resolve({ ...counts, reason }) };
      await runManualLaunchAttempt(query, null, {}, deps, { ...command, expectedAttempt: 2 });
      event({ source: "manual", outcome: "refused", reason, attempt: 2 });
    },
  );

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "https://private/token"])(
    "does not echo malformed attempts (%s)", async (expectedAttempt) => {
      const input = JSON.parse(JSON.stringify({ ...command, expectedAttempt })) as ManualCommand;
      await runManualLaunchAttempt(query, null, {}, dependencies(), input);
      event({ outcome: "refused", reason: "attempt_invalid", attempt: null });
    },
  );

  it("honors an explicit manual telemetry opt-out in production", async () => {
    using log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = { ...dependencies(LAUNCH_BATCH_A), telemetry: null };
    expect(await runManualLaunchAttempt(query, null, {}, deps, command)).toMatchObject({ reason: "nothing_missing" });
    expect(log).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });

  it("defaults to the console when manual telemetry is unspecified", async () => {
    using log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = { ...dependencies(LAUNCH_BATCH_A), telemetry: undefined };
    await runManualLaunchAttempt(query, null, {}, deps, command);
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("catalog_launch_slot"));
  });

});

describe("launch telemetry delivery and execution", () => {
  it("refuses development without emission", async () => {
    const result = await runManualLaunchAttempt(query, null, {}, dependencies(), { ...command, environment: "development" });
    expect(result.reason).toBe("manual_not_production");
    expect(lines).toEqual([]);
  });

  it("isolates a throwing sink", async () => {
    const deps = { ...dependencies(), telemetry: { ...telemetry, sink: () => { throw new Error("sink"); } } };
    expect(await runLaunchSlotPass(query, null, {}, deps)).toMatchObject({ claimed: true });
  });

  it("reports a real manual attempt with its own key and verified skip count", async () => {
    const result = await runManualLaunchAttempt(query, null, {}, dependencies(), { ...command, expectedAttempt: 2 });
    expect(result.scan?.runId).toBe("launch-2026-12-28-a-r2");
    event({ source: "manual", attempt: 2, batch: "A", outcome: "executed", runId: result.scan?.runId,
      utcDay: "2026-12-28", attempted: 7, ingested: 7, missing: 7, skipped: 0 });
  });

  it.each(["daily_attempt_budget", "egress_ceiling", "egress_refused", "work_failures", "distinct_admission_denied"] as const)("emits one failed event for %s", async (reason) => {
    const runBatch = () => Promise.resolve({ ...counts, claimed: true, failed: 1, attempted: 1, reason });
    await runLaunchSlotPass(query, null, {}, { ...dependencies(), runBatch });
    event({ requestedBy: null, workflowRunId: null, outcome: "failed", source: "cron", failed: 1, reason });
  });

  it("does not invent settlement evidence for a lost race", async () => {
    const result = await runLaunchSlotPass(query, null, {}, { ...dependencies(), runBatch: () => Promise.resolve(counts) });
    expect(result.scan).toBeUndefined();
    event({ reason: "already_claimed", outcome: "skipped" });
  });

  it("distinguishes an empty batch", async () => {
    await runLaunchSlotPass(query, null, {}, dependencies(LAUNCH_BATCH_A));
    event({ reason: "nothing_missing", outcome: "skipped", skipped: 7, missing: 0, verifiedWorks: 7 });
  });

});

describe("publication and infrastructure telemetry", () => {
  it("redacts the failed-work payload and ignores out-of-manifest identifiers", async () => {
    const failure = { bangumiId: "259", stage: "fetch", reasonCode: "egress_ceiling", title: "private" } as const;
    const failedWorks = [failure, { ...failure, bangumiId: "https://private" }];
    const runBatch = () => Promise.resolve({ ...counts, claimed: true, failed: 1, attempted: 1, failedWorks });
    await runLaunchSlotPass(query, null, {}, { ...dependencies(), runBatch });
    event({ outcome: "failed", failedWorks: [{ bangumiId: "259", stage: "fetch", reasonCode: "egress_ceiling" }] });
  });

  it("retains execution counts when verification fails after the batch", async () => {
    const verifyWorks = vi.fn<LaunchSlotDependencies["verifyWorks"]>()
      .mockResolvedValueOnce(new Set()).mockRejectedValueOnce(new Error("private"));
    await expect(runLaunchSlotPass(query, null, {}, { ...dependencies(), verifyWorks })).rejects.toThrow("private");
    event({ outcome: "failed", reason: "unexpected_error", attempted: 7, ingested: 7, runId: "launch-2026-12-28-a" });
  });

  it("never logs the publication refusal text", async () => {
    await runLaunchSlotPass(query, inMemoryObjectStore().store, {}, dependencies(LAUNCH_WORK_IDS));
    event({ outcome: "failed", reason: "publish_invalid", attempted: 0, runId: "launch-2026-12-27-c-r2" });
  });

  it("reports the missing publication row", async () => {
    const deps = { ...dependencies(LAUNCH_WORK_IDS), readFinalRun: () => Promise.resolve(null) };
    await runLaunchSlotPass(query, inMemoryObjectStore().store, {}, deps);
    event({ reason: "no_final_run", attempted: 0 });
  });

  it("reports an absent store", async () => {
    await runLaunchSlotPass(query, null, {}, dependencies(LAUNCH_WORK_IDS));
    event({ reason: "no_snapshot_store", attempted: 0 });
  });

  it("reports unexpected failures without interpolating exception details", async () => {
    const deps = { ...dependencies(), verifyWorks: () => Promise.reject(new Error("postgres://private")) };
    await expect(runLaunchSlotPass(query, null, {}, deps)).rejects.toThrow("postgres");
    event({ outcome: "failed", reason: "unexpected_error" });
  });
});
