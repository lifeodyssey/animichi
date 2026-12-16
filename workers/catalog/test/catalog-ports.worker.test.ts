import { describe, expect, it } from "vitest";
import { catalogPorts } from "../src/ingest/catalog-daily-run";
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

    await ports.markRunFailed("daily-x", []);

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
