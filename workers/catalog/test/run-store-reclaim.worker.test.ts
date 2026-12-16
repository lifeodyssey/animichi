import { describe, expect, it } from "vitest";
import { beginRunRow } from "../src/ingest/run-store";
import { recordingCatalogPrisma } from "./fakes/plan-inspection";

/**
 * The stale-run takeover's lease clock.
 *
 * A retry that reclaims a stale `running` row becomes the run's owner at the
 * moment of the reclaim — the started time the snapshot records, the stale
 * threshold measures and the publish replays is the TAKEOVER's, not the dead
 * attempt's. A reclaim that keeps the old attempt's `started_at` hands the new
 * owner the dead one's clock: the retry's snapshot is born already hours old,
 * so the run's own staleness arithmetic and the idempotent publish's createdAt
 * are wrong by the time it takes the first attempt to die.
 *
 * The racing behaviour (one winner across two callers) is the integration
 * suite's; this suite asserts what the reclaim plan ASSIGNS.
 */

describe("beginRunRow takeover lease", () => {
  it("re-stamps started_at with the database clock when it reclaims a stale row", async () => {
    const seam = recordingCatalogPrisma([{ run_id: "daily-x", started_at: "2026-08-14T06:00:00.000Z" }]);

    await beginRunRow(seam.query, "daily-x");

    const set = updateSet(seam.plans()[0]);
    // A bound value would be a param-ref; the takeover's lease starts at the
    // database's own now(), so the stamp is a clock fragment, not a value.
    expect(set.started_at?.kind).not.toBe("param-ref");
    expect(JSON.stringify(set.started_at)).toContain("now()");
  });

  it("hands the run protocol the stamped lease through the RETURNING projection", async () => {
    // The RETURNING projection reads the row the UPDATE wrote, so with the
    // stamp in place the lease the protocol records is the takeover moment —
    // the value driving staleness and the publish's createdAt — and its raw
    // persisted form is the fencing key the completion write compares.
    const seam = recordingCatalogPrisma([{ run_id: "daily-x", started_at: "2026-08-14T06:00:00.000Z" }]);

    const acquired = await beginRunRow(seam.query, "daily-x");

    expect(acquired).toEqual({ atMs: Date.parse("2026-08-14T06:00:00.000Z"), key: "2026-08-14T06:00:00.000Z" });
    const [reclaim] = seam.plans();
    const ast = reclaim?.ast as { returning?: unknown } | undefined;
    const returning = JSON.stringify(ast?.returning);
    expect(returning).toContain("started_at");
    expect(returning).toContain("run_id");
  });

  it("normalizes a driver Date answer to the same opaque lease token", async () => {
    // The driver's timestamptz codec answers strings; a Date must never leak
    // into the fencing comparison as a live object — it normalizes to the
    // same exact token either way.
    const seam = recordingCatalogPrisma([{ run_id: "daily-x", started_at: new Date("2026-08-14T06:00:00.000Z") }]);

    const acquired = await beginRunRow(seam.query, "daily-x");

    expect(acquired).toEqual({
      atMs: Date.parse("2026-08-14T06:00:00.000Z"),
      key: "2026-08-14T06:00:00.000Z",
    });
  });

  it("a fresh insert still stamps its own start", async () => {
    const seam = recordingCatalogPrisma([], [{ run_id: "daily-x", started_at: "2026-08-14T06:00:00.000Z" }]);

    await beginRunRow(seam.query, "daily-x");

    const rows = insertRows(seam.plans()[1]);
    expect(rows[0]?.started_at?.kind).not.toBe("param-ref");
    expect(JSON.stringify(rows[0]?.started_at)).toContain("now()");
  });
});

/** An executed UPDATE plan's assignments, failing the test when the plan is not one. */
function updateSet(plan: { readonly ast: unknown } | undefined): Record<string, { kind: string }> {
  const ast = plan?.ast as { kind?: string; set?: Record<string, { kind: string }> } | undefined;
  if (ast?.kind !== "update" || ast.set === undefined) throw new Error("expected the reclaim UPDATE plan");
  return ast.set;
}

/** An executed INSERT plan's rows, failing the test when the plan is not one. */
function insertRows(plan: { readonly ast: unknown } | undefined): readonly Record<string, { kind: string }>[] {
  const ast = plan?.ast as { kind?: string; rows?: readonly Record<string, { kind: string }>[] } | undefined;
  if (ast?.kind !== "insert" || ast.rows === undefined) throw new Error("expected the run INSERT plan");
  return ast.rows;
}
