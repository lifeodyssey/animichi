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

  it("hands the run protocol the stamped lease and the row's authoritative content through the RETURNING projection", async () => {
    // The RETURNING projection reads the row the UPDATE wrote: the takeover
    // moment is the lease the protocol records — the value driving staleness
    // and the publish's createdAt — and the persisted markers and ledger are
    // the ONLY accounting the attempt may plan from. A retry that read the row
    // before a concurrent attempt rewrote it must never plan from that stale
    // snapshot, so the projection carries the authoritative content back.
    const seam = recordingCatalogPrisma([{
      run_id: "daily-x",
      started_at: "2026-08-14T06:00:00.000Z",
      published_versions: { "881887": 3 },
      failures: [{ bangumiId: "774778", stage: "fetch", reason: "anitabi timeout" }],
    }]);

    const acquired = await beginRunRow(seam.query, "daily-x");

    expect(acquired).toEqual({
      lease: { atMs: Date.parse("2026-08-14T06:00:00.000Z"), key: "2026-08-14T06:00:00.000Z" },
      published: { "881887": 3 },
      failures: [{ bangumiId: "774778", stage: "fetch", reason: "anitabi timeout" }],
    });
    const [reclaim] = seam.plans();
    const ast = reclaim?.ast as { returning?: unknown } | undefined;
    const returning = JSON.stringify(ast?.returning);
    expect(returning).toContain("started_at");
    expect(returning).toContain("run_id");
    // Without these two columns the readback cannot exist: the attempt would
    // be back to planning from its own stale read.
    expect(returning).toContain("published_versions");
    expect(returning).toContain("failures");
  });

  it("normalizes a driver Date answer to the same opaque lease token", async () => {
    // The driver's timestamptz codec answers strings; a Date must never leak
    // into the fencing comparison as a live object — it normalizes to the
    // same exact token either way.
    const seam = recordingCatalogPrisma([{ run_id: "daily-x", started_at: new Date("2026-08-14T06:00:00.000Z") }]);

    const acquired = await beginRunRow(seam.query, "daily-x");

    expect(acquired).toEqual({
      lease: { atMs: Date.parse("2026-08-14T06:00:00.000Z"), key: "2026-08-14T06:00:00.000Z" },
      published: {},
      failures: [],
    });
  });

});

describe("beginRunRow insert lease", () => {
  it("a fresh insert still stamps its own start and reads back an empty ledger", async () => {
    const seam = recordingCatalogPrisma([], [{
      run_id: "daily-x", started_at: "2026-08-14T06:00:00.000Z", published_versions: {}, failures: [],
    }]);

    const acquired = await beginRunRow(seam.query, "daily-x");

    const rows = insertRows(seam.plans()[1]);
    expect(rows[0]?.started_at?.kind).not.toBe("param-ref");
    expect(JSON.stringify(rows[0]?.started_at)).toContain("now()");
    // A brand-new row has no accounting: the claim reads back empty, and the
    // INSERT's RETURNING carries BOTH content columns — exactly as the reclaim
    // does, because the readback constraint admits no difference between the
    // two ways a row is claimed.
    expect(acquired).toMatchObject({ published: {}, failures: [] });
    const insertAst = seam.plans()[1]?.ast as { returning?: unknown } | undefined;
    const insertReturning = JSON.stringify(insertAst?.returning);
    expect(insertReturning).toContain("published_versions");
    expect(insertReturning).toContain("failures");
  });
});

/** A row the database never stamped claims with a null lease key, fenced against null. */
describe("a row without a stamped start", () => {
  it("claims with a null-key lease: the defensive form the completion write fences by IS NULL", async () => {
    const seam = recordingCatalogPrisma([{
      run_id: "daily-x", started_at: null, published_versions: {}, failures: [],
    }]);

    const acquired = await beginRunRow(seam.query, "daily-x");

    expect(acquired).toEqual({
      lease: { atMs: null, key: null },
      published: {},
      failures: [],
    });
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
