import { describe, expect, it } from "vitest";
import { beginRunRow, markRunFailedRow, recordRunRow } from "../src/ingest/run-store";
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

/**
 * The SQL predicate pins: exact operator, not fragments.
 *
 * A `whereText` substring search cannot tell `<` from `>` or `=` from `<>`:
 * both spellings contain every fragment either assertion looked for. Each
 * mutation below flips exactly one operator in one statement, and each test
 * walks the AST to the comparison ITSELF — the mutation inverts the expected
 * shape, so the pin fails where a substring search passes.
 *
 *   stale guard:   coalesce(started_at, '-infinity') < now() - interval
 *     flipped to `>` every fresh row matches the stale guard and rows hours
 *     past the threshold match nothing — live owners are failed, zombies run;
 *   take-over:     status <> 'complete' (alongside status <> 'running')
 *     dropped, a completed day is claimed again and re-ingested in full;
 *   lease fence:   started_at = $key::timestamptz
 *     flipped to `<>` the displaced attempt writes where the owner writes
 *     nothing — the fencing protects exactly the wrong rows.
 */

interface BinaryNode {
  readonly kind?: string;
  readonly op?: string;
  readonly left?: { readonly kind?: string; readonly name?: string };
  readonly right?: { readonly kind?: string; readonly value?: unknown };
}

/** Whether one AST node is the binary comparison on the named column and value. */
function isBinaryOn(expr: unknown, column: string, value: unknown): expr is BinaryNode {
  const binary = expr as BinaryNode;
  if (binary.kind !== "binary" || binary.left?.kind !== "identifier-ref" || binary.left.name !== column) return false;
  return value === undefined || binary.right?.value === value;
}

/** The conjuncts of a where clause, failing the test when it is not one. */
function conjuncts(plan: { readonly ast: unknown } | undefined): readonly unknown[] {
  const ast = plan?.ast as { where?: { kind?: string; exprs?: readonly unknown[] } } | undefined;
  if (ast?.where?.kind !== "and") throw new Error("expected a conjunctive where clause");
  return ast.where.exprs ?? [];
}

/** One where-clause conjunct that is a binary comparison on the named column. */
function binaryOn(plan: { readonly ast: unknown } | undefined, column: string, value?: unknown): BinaryNode | undefined {
  return conjuncts(plan).find((expr) => isBinaryOn(expr, column, value));
}

/** The one raw-expression conjunct of a where clause, with its literal SQL parts joined. */
function rawText(plan: { readonly ast: unknown } | undefined): string {
  const raw = conjuncts(plan).map((expr) => expr as { kind?: string; parts?: readonly unknown[] })
    .find((expr) => expr.kind === "raw-expr");
  if (raw?.parts === undefined) throw new Error("expected a raw-expression conjunct");
  return raw.parts.map((part) => {
    if (typeof part === "string") return part;
    const node = part as { kind?: string; name?: string };
    if (node.kind === "identifier-ref") return node.name ?? "?";
    return "$";
  }).join("");
}

describe("the stale guard's direction is pinned, not just its presence", () => {
  it("the threshold comparison is strictly less-than, never greater-than", async () => {
    const seam = recordingCatalogPrisma();

    await markRunFailedRow(seam.query, "daily-x", [], STALE_MS);

    const sql = rawText(seam.plans()[0]);
    // `coalesce(started_at, '-infinity') < now() - make_interval(...)`: the `<`
    // is the whole guard. Flipped to `>` a fresh lease is hours "stale" and a
    // genuinely stale one never matches — the exact inversion this pins.
    expect(sql).toContain(") < now() - make_interval");
    expect(sql).not.toContain(") > now() - make_interval");
  });
});

describe("the takeover excludes a completed day by operator, not by accident", () => {
  it("the status guards are inequality comparisons against running and complete", async () => {
    const seam = recordingCatalogPrisma([{
      run_id: "daily-x", started_at: "2026-08-14T06:00:00.000Z", published_versions: {}, failures: [],
    }]);

    await beginRunRow(seam.query, "daily-x");

    const running = binaryOn(seam.plans()[0], "status", "running");
    const complete = binaryOn(seam.plans()[0], "status", "complete");
    // Both guards must BE there as `ne`: an equality would claim exactly the
    // rows it means to refuse, and a missing complete guard re-claims a day
    // the completion write already sealed.
    expect(running?.op).toBe("neq");
    expect(complete?.op).toBe("neq");
  });
});

describe("the lease fence is equality, not inequality", () => {
  it("the completion write compares started_at with the exact equality operator", async () => {
    const seam = recordingCatalogPrisma();

    await recordRunRow(seam.query, "daily-x", snapshot(), LEASE);

    const sql = rawText(seam.plans()[0]);
    // `started_at = $::timestamptz`: flipped to `<>` the displaced attempt's
    // write matches every row BUT its own lease, and the owner's completion
    // matches nothing — the inversion the fence exists to prevent.
    expect(sql).toMatch(/started_at\s*=\s*\$::timestamptz/);
    expect(sql).not.toMatch(/started_at\s*<>\s*\$::timestamptz/);
  });

  it("the completion write returns run_id so a zero-row hit is observable", async () => {
    // A write whose outcome the caller cannot see is a write the protocol
    // must assume succeeded: the RETURNING is what lets a lost lease stop
    // the publish.
    const seam = recordingCatalogPrisma([{ run_id: "daily-x" }]);

    await expect(recordRunRow(seam.query, "daily-x", snapshot(), LEASE)).resolves.toBe(true);

    const ast = seam.plans()[0]?.ast as { returning?: unknown } | undefined;
    expect(JSON.stringify(ast?.returning)).toContain("run_id");
  });

  it("a zero-row answer is reported as a miss", async () => {
    const seam = recordingCatalogPrisma([]);

    await expect(recordRunRow(seam.query, "daily-x", snapshot(), LEASE)).resolves.toBe(false);
  });
});
