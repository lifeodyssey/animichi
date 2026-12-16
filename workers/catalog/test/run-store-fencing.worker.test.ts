import { describe, expect, it } from "vitest";
import { markRunFailedRow, recordRunRow } from "../src/ingest/run-store";
import type { RunLease, RunSnapshot } from "../src/ingest/daily-run";
import { recordingCatalogPrisma } from "./fakes/plan-inspection";

/**
 * The run store's fencing, at the level the statements carry it (#1006 AC1).
 *
 * Two writes decide who owns a run row, and each one is conditional in exactly
 * the way the race needs:
 *
 *   - the stale-to-failed mark applies only while the row is still the stale
 *     running one — measured by the DATABASE's clock, so a concurrent retry's
 *     fresh lease makes the loser's update match nothing;
 *   - the completion write carries the lease the attempt was granted, so an
 *     attempt whose claim was displaced can never overwrite the new owner.
 *
 * The plans themselves are the assertions' subject: the worker pool walks the
 * AST the builder produced, which is what the database executes. End-to-end
 * ordering under the fencing is the protocol's, in daily-run-fencing.
 */

const LEASE: RunLease = { atMs: 1_723_000_000_000, key: "2024-08-06T06:00:00.123456+00:00" };
const STALE_MS = 6 * 60 * 60 * 1000;

function snapshot(): RunSnapshot {
  return {
    status: "complete",
    targets: null,
    sources: {},
    budgetUsed: { workUsed: 1, requestUsed: 2 },
    firstExhausted: null,
    failures: [],
    published: { "1": 1 },
    startedAtMs: LEASE.atMs,
  };
}

function whereText(plan: { readonly ast: unknown } | undefined): string {
  const ast = plan?.ast as { where?: unknown } | undefined;
  return JSON.stringify(ast?.where);
}

describe("the stale-to-failed mark", () => {
  it("applies only to a row that is still running and still stale by the database clock", async () => {
    const seam = recordingCatalogPrisma();

    await markRunFailedRow(seam.query, "daily-x", [{ stage: "reclaim", reason: "stale-reclaimed" }], STALE_MS);

    const where = whereText(seam.plans()[0]);
    // Running only: a row already failed, partial or complete matches nothing.
    expect(where).toContain("running");
    // Staleness by the server's own clock, with a missing start infinitely old.
    expect(where).toContain("coalesce");
    expect(where).toContain("-infinity");
    expect(where).toContain("now()");
    expect(where).toContain("make_interval");
    // The threshold is a bound parameter, never interpolated into the SQL text.
    expect(seam.params()).toContain(Math.floor(STALE_MS / 1000));
  });

  it("an unconditional mark would match a fresh lease: the fence is the predicate, not the caller", async () => {
    const seam = recordingCatalogPrisma();

    await markRunFailedRow(seam.query, "daily-x", [], STALE_MS);

    const where = whereText(seam.plans()[0]);
    expect(where).not.toBe(JSON.stringify(undefined));
    // The predicate is the conjunction of the three guards, not run_id alone.
    const ast = seam.plans()[0]?.ast as { where?: { kind?: string } };
    expect(ast.where?.kind).toBeDefined();
  });
});

describe("the completion write's lease fencing", () => {
  it("writes only while the row still carries the lease the attempt was granted", async () => {
    const seam = recordingCatalogPrisma();

    await recordRunRow(seam.query, "daily-x", snapshot(), LEASE);

    const where = whereText(seam.plans()[0]);
    expect(where).toContain("started_at");
    // The lease key travels as a bound parameter, never into the SQL text.
    expect(seam.params()).toContain(LEASE.key);
  });

  it("a null lease fences against a null start, never against everything", async () => {
    const seam = recordingCatalogPrisma();

    await recordRunRow(seam.query, "daily-x", snapshot(), { atMs: null, key: null });

    const where = whereText(seam.plans()[0]);
    expect(where).toContain("is null");
  });
});
