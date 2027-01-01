/**
 * SUT: the batch-C run readback (`readLatestLaunchRun` in
 * `src/scheduled/launch-batch.ts`), the atomic claim gate and the claimed
 * batch's accounting fold — the publication key's presence/absence is what the
 * publish retry binds to, and a run row with no batch-C history answers null
 * rather than a fabricated key.
 *
 * The readback's SELECTION and ORDER are the plan's, proven against a real
 * database in `launch-run-readback.integration.test.ts`; the fake executor
 * neither filters nor sorts, so what these cases pin is the readback taking
 * the row the plan answered instead of re-deciding it in memory.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readLatestLaunchRun, runLaunchBatch } from "../src/scheduled/launch-batch";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { stubFetch } from "./integration-upstream-stubs";

afterEach(() => { vi.unstubAllGlobals(); });

describe("the final batch's durable run readback", () => {
  it("answers the newest batch-C run row with its persisted start", async () => {
    const query = fakeCatalogPrisma(
      [
        { run_id: "launch-2026-12-28-c-r10", started_at: "2026-12-28T12:17:00Z" },
        { run_id: "launch-2026-12-28-c-r9", started_at: "2026-12-28T12:17:00Z" },
      ],
    );
    const found = await readLatestLaunchRun(query);
    expect(found).toEqual({ runId: "launch-2026-12-28-c-r10", startedAt: "2026-12-28T12:17:00Z" });
  });

  it("a run row that never stamped a start reads back an empty start, not null", async () => {
    const query = fakeCatalogPrisma(
      [{ run_id: "launch-2026-12-28-c", started_at: null }],
    );
    expect(await readLatestLaunchRun(query)).toEqual({ runId: "launch-2026-12-28-c", startedAt: "" });
  });

  it("answers null while no batch-C run row exists — the publication key is unknown", async () => {
    const query = fakeCatalogPrisma([]);
    expect(await readLatestLaunchRun(query)).toBeNull();
  });
});


describe("the claimed batch's accounting fold", () => {
  it("a batch whose first fetch fails counts the spent work and marks itself claimed", async () => {
    let calls = 0;
    stubFetch(() => {
      calls += 1;
      return new Response("upstream down", { status: 408 });
    });
    const query = fakeCatalogPrisma(
      [], [{ run_id: "ledger" }], [], [{ published_versions: {} }],
      [{ run_id: "launch-2026-12-28-a", started_at: "2026-12-28T08:17:00Z", published_versions: {}, failures: [] }],
      [{ run_id: "ledger" }], [],
      [{ run_id: "launch-2026-12-28-a" }],
    );
    const result = await runLaunchBatch(query, "launch-2026-12-28-a", ["100"], {}, Date.UTC(2026, 11, 28, 8, 17));
    expect(calls).toBe(2);
    expect(result).toMatchObject({ reason: "work_failures", attempted: 1, ingested: 0, skipped: 0, failed: 1, claimed: true });
  });
});

describe("the batch's atomic claim gate", () => {
  it("a delivery whose insert answers no row spends no upstream call and reports no work", async () => {
    let calls = 0;
    stubFetch(() => {
      calls += 1;
      return new Response("the upstream must not be reached", { status: 500 });
    });
    const query = fakeCatalogPrisma([], [{ run_id: "ledger" }], [], [{ published_versions: {} }], []);
    const result = await runLaunchBatch(query, "launch-2026-12-28-a", ["100"], {}, Date.UTC(2026, 11, 28, 8, 17));
    expect(calls).toBe(0);
    expect(result).toMatchObject({ reason: "already_claimed", attempted: 0, ingested: 0, skipped: 0, failed: 0 });
  });
});
