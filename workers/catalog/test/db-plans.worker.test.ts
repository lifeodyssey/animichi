import { describe, expect, it } from "vitest";
import { catalogClient } from "../src/db/prisma";
import { appendJsonbEntries, atServerClock, atServerNow, insertOrIgnore, mergeJsonbKey, upsert } from "../src/db/plans";

/**
 * The two plan repairs (#1630), at the level they are stated.
 *
 * `upsert` and `atServerNow` / `atServerClock` are what the builder cannot say:
 * an INSERT has no conflict clause, and a write value is BOUND, so a column
 * cannot be assigned the database's own clock. Both are repairs on an AST the
 * builder already produced, so the assertions here are about the AST that comes
 * back out — the conflict clause's shape, and the clock fragment's own
 * `now() + make_interval(secs => $n)` form with the offset BOUND rather than
 * rendered.
 *
 * Whether Postgres accepts them is not this suite's question: `enrich` runs end
 * to end on the real plane in enrich.integration.test.ts, and the guarded claims
 * race there too (ingest-jobs.integration.test.ts).
 */

const sql = catalogClient().sql;

/** An INSERT plan over a table with a conflict target and a clock column. */
function insertPlan() {
  return sql.public.raw_bangumi.insert([{ work_id: "w-1", payload: {} }]).returning("work_id").build();
}

/** An UPDATE plan over the same table. */
function updatePlan() {
  return sql.public.ingest_jobs.update({ status: "failed" }).where((fields, match) => match.eq(fields.work_id, "w-1")).build();
}

describe("upsert", () => {
  it("adds a conflict clause naming the target and copying EXCLUDED's columns", () => {
    const plan = upsert(insertPlan(), { target: ["work_id"], update: ["payload", "fetched_at"] });

    const ast = plan.ast as { kind: string; onConflict?: unknown };
    expect(ast.kind).toBe("insert");
    expect(ast.onConflict).toBeDefined();
    // The assignments copy the proposed row; they carry no caller value.
    const clause = JSON.stringify(ast.onConflict);
    expect(clause).toContain("excluded");
    expect(clause).toContain("payload");
    expect(clause).toContain("fetched_at");
  });

  it("keeps the plan's own projection, so RETURNING still reads back", () => {
    const plan = upsert(insertPlan(), { target: ["work_id"], update: ["payload"] });

    expect(JSON.stringify(plan.ast)).toContain("work_id");
  });

  it("refuses a repair with no columns — an empty clause is not a no-op", () => {
    expect(() => upsert(insertPlan(), { target: [], update: ["payload"] })).toThrow(/at least one column/);
    expect(() => upsert(insertPlan(), { target: ["work_id"], update: [] })).toThrow(/at least one column/);
  });

  it("refuses a plan that is not an INSERT", () => {
    expect(() => upsert(updatePlan() as never, { target: ["work_id"], update: ["payload"] }))
      .toThrow(/expected an INSERT plan/);
  });
});

describe("atServerNow / atServerClock", () => {
  it("stamps an UPDATE's column with the server clock, not a bound value", () => {
    const plan = atServerNow(updatePlan(), ["finished_at"]);

    const { set } = plan.ast as { set: Record<string, { kind: string }> };
    // A bound value would be a `param-ref` carrying a wall-clock string; the
    // stamp has to be the database's own `now()`.
    expect(set.finished_at?.kind).not.toBe("param-ref");
    expect(JSON.stringify(set.finished_at)).toContain("now()");
  });

  it("stamps an INSERT's rows, which is the branch a new row needs", () => {
    const plan = atServerNow(insertPlan(), ["fetched_at"]);

    const { rows } = plan.ast as { rows: readonly Record<string, { kind: string }>[] };
    expect(rows[0]?.fetched_at?.kind).not.toBe("param-ref");
    expect(JSON.stringify(rows[0]?.fetched_at)).toContain("now()");
  });

  it("offsets a stamp by its own seconds, BOUND rather than rendered", () => {
    const plan = atServerClock(updatePlan(), { negative_cached_until: 3600 });

    const { set } = plan.ast as { set: Record<string, unknown> };
    const text = JSON.stringify(set.negative_cached_until);
    expect(text).toContain("make_interval");
    // The offset travels as a parameter value, so no caller number reaches SQL text.
    expect(text).toContain("param-ref");
    expect(text).toContain("3600");
  });

  it("refuses a plan that is neither an INSERT nor an UPDATE", () => {
    const select = sql.public.ingest_jobs.select("work_id").build();
    expect(() => atServerNow(select as never, ["finished_at"])).toThrow(/expected an INSERT or UPDATE plan/);
    expect(() => atServerNow(updatePlan(), [])).toThrow(/at least one column/);
  });
});

describe("appendJsonbEntries", () => {
  it("re-points the column's assignment at an atomic append of the row's own array", () => {
    const plan = appendJsonbEntries(updatePlan(), "failures", [{ stage: "reclaim" }]);

    const setJson = JSON.stringify((plan.ast as { set?: unknown }).set);
    // coalesce(col, '[]') || $entries: the row's own content leads, the
    // appended entries travel as one bound jsonb parameter — never a
    // whole-array replacement of a stale read.
    expect(setJson).toContain("coalesce");
    expect(setJson).toContain("||");
    expect(setJson).toContain("pg/jsonb@1");
    expect((plan.ast as { kind: string }).kind).toBe("update");
  });

  it("refuses a plan that is not an UPDATE", () => {
    expect(() => appendJsonbEntries(insertPlan() as never, "failures", []))
      .toThrow(/expected an UPDATE plan/);
  });
});

describe("mergeJsonbKey", () => {
  it("re-points the column's assignment at an atomic key merge of the row's own object", () => {
    const plan = mergeJsonbKey(updatePlan(), "published_versions", "1042");

    const setJson = JSON.stringify((plan.ast as { set?: unknown }).set);
    // coalesce(col, '{}') || jsonb_build_object($key::text, 1): the row's own
    // object leads, the key travels as one bound text parameter — never a
    // whole-object replacement of a stale read, and never a value in SQL text.
    expect(setJson).toContain("coalesce");
    expect(setJson).toContain("jsonb_build_object");
    expect(setJson).toContain("pg/jsonb@1");
    expect((plan.ast as { kind: string }).kind).toBe("update");
  });

  it("binds the work id as a parameter value, never rendered", () => {
    const plan = mergeJsonbKey(updatePlan(), "published_versions", "1042");

    const setJson = JSON.stringify((plan.ast as { set?: unknown }).set);
    // The bound key keeps its text codec and its cast into the fragment —
    // jsonb_build_object is variadic, so the cast is what types the parameter.
    expect(setJson).toContain("param-ref");
    expect(setJson).toContain("pg/text@1");
    expect(setJson).toContain("::text");
    expect(planParamsOf(plan)).toContain("1042");
  });

  it("refuses a plan that is not an UPDATE", () => {
    expect(() => mergeJsonbKey(insertPlan() as never, "published_versions", "1042"))
      .toThrow(/expected an UPDATE plan/);
    const select = sql.public.ingest_jobs.select("work_id").build();
    expect(() => mergeJsonbKey(select as never, "published_versions", "1042"))
      .toThrow(/expected an UPDATE plan/);
  });
});

/** Every value the plan binds, collected out of the AST — the shape the executor sends. */
function planParamsOf(plan: { readonly ast: unknown }): unknown[] {
  const collected: unknown[] = [];
  walkNode(plan.ast, collected);
  return collected;
}

/** Walk one AST node tree, gathering every parameter's bound value. */
function walkNode(node: unknown, collected: unknown[]): void {
  if (typeof node !== "object" || node === null) return;
  if (Array.isArray(node)) {
    for (const child of node) walkNode(child, collected);
    return;
  }
  const record = node as Record<string, unknown>;
  if (record.kind === "param-ref") collected.push(record.value);
  for (const value of Object.values(record)) walkNode(value, collected);
}

describe("insertOrIgnore", () => {
  it("adds ON CONFLICT DO NOTHING with no update assignments", () => {
    const plan = insertOrIgnore(insertPlan());

    const ast = plan.ast as { kind: string; onConflict?: unknown };
    expect(ast.kind).toBe("insert");
    expect(ast.onConflict).toBeDefined();
    const clause = JSON.stringify(ast.onConflict);
    expect(clause).not.toContain("excluded");
  });

  it("refuses a plan that is not an INSERT", () => {
    expect(() => insertOrIgnore(updatePlan() as never)).toThrow(/expected an INSERT plan/);
  });
});
