import { describe, expect, it } from "vitest";
import { catalogDailyRun, catalogPorts } from "../src/ingest/catalog-daily-run";
import type { RunLease, RunSnapshot } from "../src/ingest/daily-run";
import { recordingCatalogPrisma } from "./fakes/plan-inspection";

/**
 * The production port wiring (`src/ingest/catalog-daily-run.ts`): each port
 * the protocol calls must reach the store adapter it stands for, carrying the
 * policy's own staleness window into the fenced mark. The store adapters'
 * semantics are their own suites'; this suite pins the wiring itself — a
 * dropped argument or an un-called closure here is invisible to every test
 * that substitutes the ports.
 */

const STALE_MS = 6 * 60 * 60 * 1000;
const LEASE: RunLease = { atMs: 1_723_000_000_000, key: "k" };

function snapshot(): RunSnapshot {
  return {
    status: "complete",
    targets: null,
    sources: {},
    budgetUsed: { workUsed: 0, requestUsed: 0 },
    firstExhausted: null,
    failures: [],
    published: {},
    startedAtMs: LEASE.atMs,
  };
}

describe("the production RunPorts wiring", () => {
  it("the fenced mark carries the policy's own staleness window into the store plan", async () => {
    const seam = recordingCatalogPrisma();
    const ports = catalogPorts(seam.query, "daily-x", 2, {}, STALE_MS);

    await ports.markRunFailed("daily-x");

    expect(seam.statements()).toBe(1);
    expect(seam.params()).toContain(Math.floor(STALE_MS / 1000));
  });

  it("the completion write carries the lease through to the store plan", async () => {
    const seam = recordingCatalogPrisma();
    const ports = catalogPorts(seam.query, "daily-x", 2, {}, STALE_MS);

    await ports.recordRun("daily-x", snapshot(), LEASE);

    expect(seam.statements()).toBe(1);
    expect(seam.params()).toContain(LEASE.key);
  });

  it("the reservation reads the row back through the store adapter", async () => {
    const seam = recordingCatalogPrisma([{ run_id: "daily-x", started_at: "2024-08-06T00:00:00.000Z" }]);
    const ports = catalogPorts(seam.query, "daily-x", 2, {}, STALE_MS);

    const lease = await ports.beginRun("daily-x");

    expect(lease).not.toBe(false);
    expect(seam.statements()).toBe(1);
  });
});

describe("the default arguments", () => {
  it("catalogPorts without upstream or a staleness window wires the defaults", async () => {
    // The defaults are load-bearing for every caller that omits them: the
    // default upstream is the empty access and the default window is the
    // six-hour fence, so the wiring test calls exactly that form.
    const seam = recordingCatalogPrisma();
    const ports = catalogPorts(seam.query, "daily-x", 2);

    await ports.markRunFailed("daily-x");

    expect(seam.params()).toContain(Math.floor(STALE_MS / 1000));
  });

  it("catalogDailyRun without upstream or a run id runs the day's own key", async () => {
    // The derive-the-key default is the scheduled path's own: an empty
    // selection completes immediately, the run writes through the real ports,
    // and the outcome carries the key and the persisted start.
    // The protocol's statements in order: the pre-claim read (no row), the
    // reclaim (nothing), the insert (its stamped row), the retention ranking
    // (nothing to sweep), the fenced completion write (hit, via RETURNING).
    const stamped = "2026-08-14T06:00:00.000Z";
    const seam = recordingCatalogPrisma(
      [],
      [],
      [{ run_id: "daily-2026-08-14", started_at: stamped, published_versions: {}, failures: [] }],
      [],
      [{ run_id: "daily-2026-08-14" }],
    );
    const inputs = { discovery: [], knownIds: new Set<string>(), tiered: [] };
    const epochMs = Date.UTC(2026, 7, 14, 6, 0);

    const outcome = await catalogDailyRun(seam.query, epochMs, inputs, {
      staleRunningMs: STALE_MS,
      tierIntervals: { high: 86_400_000, medium: 604_800_000, low: 2_592_000_000 },
      newWorkCap: 50,
      keepHistory: 2,
      budget: { workLimit: 35, requestLimit: 10_000 },
    });

    expect(outcome.runId).toBe("daily-2026-08-14");
    expect(outcome.status).toBe("complete");
    expect(outcome.createdAt).toMatch(/^2026-08-14T/);
  });
});
