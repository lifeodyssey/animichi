import { afterEach, describe, expect, it, vi } from "vitest";
import { spendWork } from "../src/ingest/budgets";
import type { RunWorkOutcome } from "../src/ingest/daily-run";
import { ingestRunWork } from "../src/ingest/run-ingest";
import { runLaunchBatch } from "../src/scheduled/launch-batch";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";

vi.mock("../src/ingest/run-ingest", () => ({ ingestRunWork: vi.fn() }));
const ingest = vi.mocked(ingestRunWork);
const epoch = Date.UTC(2026, 11, 28, 8, 17);
const runId = "launch-2026-12-28-a";
const ledger = [{ run_id: "launch-usage-2026-12-28" }];
const row = [{ run_id: runId, started_at: new Date(epoch).toISOString(), published_versions: {}, failures: [] }];
afterEach(() => { ingest.mockReset(); });

function batch(signal = new AbortController().signal) {
  const db = fakeCatalogPrisma([], ledger, [], [{ published_versions: {} }], row, ledger, [], row);
  return runLaunchBatch(db, runId, ["259"], { signal }, epoch);
}

function answer(result: RunWorkOutcome) {
  ingest.mockImplementationOnce((_query, _id, _runId, budget) => {
    spendWork(budget, 2);
    return Promise.resolve(result);
  });
}

describe("runLaunchBatch work accounting", () => {
  it("counts successful ingestion without a failure reason", async () => {
    answer({ outcome: "ingested" });
    expect(await batch()).toMatchObject({ attempted: 1, ingested: 1, failed: 0, reason: undefined, failedWorks: [] });
  });

  it("stops before work when the pass has expired", async () => {
    const controller = new AbortController();
    controller.abort();
    const db = fakeCatalogPrisma([], ledger, [], [{ published_versions: {} }], row, [], row);
    const result = await runLaunchBatch(db, runId, ["259"], { signal: controller.signal }, epoch);
    expect(result).toMatchObject({ reason: "deadline", attempted: 0, failedWorks: [] });
    expect(ingest).not.toHaveBeenCalled();
  });

  it("distinguishes an in-flight abort from a distinct ledger denial", async () => {
    const controller = new AbortController();
    ingest.mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve({ outcome: "exhausted" });
    });
    expect(await batch(controller.signal)).toMatchObject({ reason: "deadline", attempted: 0, failedWorks: [] });
  });

  it("does not fabricate a work failure for a distinct ledger denial", async () => {
    ingest.mockResolvedValueOnce({ outcome: "exhausted" });
    expect(await batch()).toMatchObject({ reason: "distinct_admission_denied", attempted: 0, failedWorks: [] });
  });

  it.each([[true, "egress_ceiling"], [undefined, "egress_refused"]] as const)(
    "classifies a system refusal (ceiling %s)", async (egressCeiling, reason) => {
      answer({ outcome: "fetchFailed", systemRefusal: true, egressCeiling, source: "anitabi", attempted: ["anitabi"], reason: "private" });
      const result = await batch();
      expect(result).toMatchObject({ reason, failed: 1, failedWorks: [{ bangumiId: "259", stage: "fetch", reasonCode: reason }] });
    },
  );

  it("keeps the failing pipeline stage and drops raw details", async () => {
    answer({ outcome: "pipelineFailed", stage: "quality", reason: "private" });
    const result = await batch();
    expect(result.failedWorks).toEqual([{ bangumiId: "259", stage: "quality", reasonCode: "work_failures" }]);
  });
});
