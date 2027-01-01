/**
 * The three things a Prisma 8 builder plan cannot say (#1630).
 *
 * `db.sql.<ns>.<table>.insert(rows)` / `.update(set)` produce parameterised plans,
 * but the builder's surface stops at `returning`, `annotate` and `build`:
 *
 *   - an INSERT has no conflict clause, so an upsert cannot be stated. The AST
 *     beneath it models `ON CONFLICT … DO UPDATE SET` and the Postgres renderer
 *     emits exactly that form — and no conflict `WHERE`, which is why the gated
 *     claims (`ingest/jobs.ts`, `ingest/run-store.ts`) state their predicate on
 *     an `update(…)` instead;
 *   - a write value is a BOUND value, so a column cannot be assigned the
 *     database's own clock: `now()` is not something the worker can bind.
 *     Nor can it append: a jsonb array written whole replaces whatever the
 *     row holds, so an append-only write is `coalesce(col, '[]') || $entries`
 *     — the column referenced in the expression, the entries a bound jsonb
 *     parameter;
 *   - a column the database GENERATES cannot be written, yet since rc.20 the
 *     INSERT's row type requires it: the contract has no form for a stored
 *     generated column, so it types one as a plain required column.
 *
 * All three are plan-level repairs on an AST the builder already produced, and
 * all hand the same plan back through `planFromAst`, so the row values, their
 * parameter binding, the projection and the result type are untouched. A repair
 * names columns; the only value one carries is the interval a clock stamp is
 * offset by, and that one is bound (`param`) rather than rendered, so there is
 * no path from caller input into SQL text here.
 */
import { ColumnRef, DefaultValueExpr, IdentifierRef, InsertOnConflict, RawExpr, param } from "@prisma/orm-postgres/relational-core";
import type { AnyExpression, InsertAst, UpdateAst } from "@prisma/orm-postgres/relational-core";
import { planFromAst } from "@prisma/orm-postgres/relational-core/plan";
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { CatalogPrisma } from "./prisma";
import { planContract } from "./plan-contract";

/** Which columns a conflict update overwrites with the row that was proposed. */
export interface ConflictUpdate {
  /** The conflict target columns, in the table's own names. */
  readonly target: readonly string[];
  /** Columns the update assigns from the proposed row (`EXCLUDED.<column>`). */
  readonly update: readonly string[];
}

/** Add the conflict clause to a builder-built INSERT plan, keeping its projection. */
export function upsert<Row>(insert: SqlOrmPlan<Row>, conflict: ConflictUpdate): SqlOrmPlan<Row> {
  const clause = InsertOnConflict.on(refs(conflict.target)).doUpdateSet(assignments(conflict.update));
  return planFromAst<Row>(insertAstOf(insert).withOnConflict(clause), planContract());
}

/**
 * Add `ON CONFLICT DO NOTHING` to a builder-built INSERT plan: the row is
 * created if absent and left exactly as it is otherwise, with no error and no
 * overwrite. The distinct-work UTC ledger creates its day row this way
 * (`../ingest/daily-distinct`): the existence claim and the admission are two
 * separate atomic steps, so a first-of-day race can never produce the
 * false-denial a read-then-decide branch would.
 */
export function insertOrIgnore<Row>(insert: SqlOrmPlan<Row>): SqlOrmPlan<Row> {
  return planFromAst<Row>(insertAstOf(insert).withOnConflict(InsertOnConflict.doNothing()), planContract());
}

/** Assign `now()` — the transaction timestamp — to the named columns of a write plan. */
export function atServerNow<Row>(plan: SqlOrmPlan<Row>, columns: readonly string[]): SqlOrmPlan<Row> {
  assertNamed(columns);
  return atServerClock(plan, Object.fromEntries(columns.map((name) => [name, 0])));
}

/**
 * Assign the server clock to named columns of a write plan, each offset by its
 * own number of seconds — `now() + make_interval(secs => $n)`, so a negative
 * cache's park-until is the DATABASE's clock and the offset stays a bound value.
 */
export function atServerClock<Row>(
  plan: SqlOrmPlan<Row>,
  offsets: Readonly<Record<string, number>>,
): SqlOrmPlan<Row> {
  const columns = Object.keys(offsets);
  assertNamed(columns);
  const ast = plan.ast;
  if (ast.kind === "update") return planFromAst<Row>(withStampsSet(ast, offsets), planContract());
  if (ast.kind === "insert") {
    return planFromAst<Row>(withStampsRows(insertAstOf(plan), offsets), planContract());
  }
  throw new Error(`expected an INSERT or UPDATE plan, received ${ast.kind}`);
}

/**
 * The columns the database generates (`GENERATED ALWAYS … STORED`) on the tables a catalog
 * INSERT writes. The data-plane baseline generates `points.latitude` / `longitude` over
 * `location` (its `generated-columns.ts`), and Postgres refuses any value but DEFAULT for
 * either (`428C9`).
 */
const GENERATED_COLUMNS = { points: ["latitude", "longitude"] } as const;

/**
 * Send DEFAULT for every generated column of a builder-built INSERT, so the database writes
 * them. The builder has still checked each row against the contract, generated columns
 * included; the caller hands it the row's own coordinates, the values the database derives
 * from the same `location`, and those values are not sent.
 */
export function generatedByTheDatabase<Row>(insert: SqlOrmPlan<Row>, table: keyof typeof GENERATED_COLUMNS): SqlOrmPlan<Row> {
  const defaults = Object.fromEntries(GENERATED_COLUMNS[table].map((name) => [name, new DefaultValueExpr()]));
  const ast = insertAstOf(insert);
  return planFromAst<Row>(ast.withRows(ast.rows.map((row) => ({ ...row, ...defaults }))), planContract());
}

/** Every assignment copies the proposed row's own column — never a bound value. */
function assignments(columns: readonly string[]): Record<string, AnyExpression> {
  assertNamed(columns);
  return Object.fromEntries(columns.map((name) => [name, ColumnRef.of("excluded", name)]));
}

/** The conflict target, named as `EXCLUDED`'s own columns so one list serves both halves. */
function refs(columns: readonly string[]): ColumnRef[] {
  assertNamed(columns);
  return columns.map((name) => ColumnRef.of("excluded", name));
}

/** The update's assignments with the named columns set to the server clock. */
function withStampsSet(ast: UpdateAst, offsets: Readonly<Record<string, number>>): UpdateAst {
  return ast.withSet({ ...ast.set, ...stampColumns(offsets) });
}

/** The insert's rows with the named columns set to the server clock. */
function withStampsRows(ast: InsertAst, offsets: Readonly<Record<string, number>>): InsertAst {
  return ast.withRows(ast.rows.map((row) => ({ ...row, ...stampColumns(offsets) })));
}

/** One clock stamp per named column, offset by its own seconds. */
function stampColumns(offsets: Readonly<Record<string, number>>): Record<string, RawExpr> {
  return Object.fromEntries(Object.entries(offsets).map(([name, seconds]) => [name, stamp(seconds)]));
}

/** `now() + make_interval(secs => $n)` as a fragment carrying the timestamp codec. */
function stamp(seconds: number): RawExpr {
  return new RawExpr({
    parts: ["now() + make_interval(secs => ", param(seconds, { codecId: "pg/int4@1" }), ")"],
    returns: { codecId: "pg/timestamptz-string@1", nullable: false },
  });
}

/** The plan's AST, which a builder INSERT always produces. */
function insertAstOf<Row>(insert: SqlOrmPlan<Row>): InsertAst {
  const { ast } = insert;
  if (ast.kind !== "insert") throw new Error(`expected an INSERT plan, received ${ast.kind}`);
  return ast;
}

function assertNamed(columns: readonly string[]): void {
  if (columns.length === 0) throw new Error("a plan repair needs at least one column");
}

/**
 * Re-point an UPDATE's assignment of one jsonb array column at an atomic
 * append of `entries` to the ROW's own array — `coalesce(col, '[]') || $entries`
 * — rather than the bound whole-array replacement the builder produced. A
 * replacement write carries what the caller last read; a concurrent attempt
 * that wrote the same column meanwhile is silently dropped. An append never
 * drops anything: whatever the row carries at the instant the statement
 * executes is preserved, and the caller's entries land after it.
 */
export function appendJsonbEntries<Row>(plan: SqlOrmPlan<Row>, column: string, entries: readonly unknown[]): SqlOrmPlan<Row> {
  const ast = plan.ast;
  if (ast.kind !== "update") throw new Error(`expected an UPDATE plan, received ${ast.kind}`);
  const append = new RawExpr({
    parts: ["coalesce(", new IdentifierRef(column), ", '[]'::jsonb) || ", param(entries, { codecId: "pg/jsonb@1" }), "::jsonb"],
    returns: { codecId: "pg/jsonb@1", nullable: false },
  });
  return planFromAst<Row>(ast.withSet({ ...ast.set, [column]: append }), planContract());
}

/**
 * Re-point an UPDATE's assignment of one jsonb OBJECT column at an atomic
 * single-key merge — `coalesce(col, '{}') || jsonb_build_object($key, 1)` —
 * rather than a bound whole-object replacement. The distinct-work UTC ledger
 * (`../ingest/daily-distinct`) admits a work id and records it in one
 * statement, so the merge must apply to whatever the row carries at the
 * instant it executes, exactly like the array append above: a replacement
 * write would silently drop a concurrent pass's keys, and a dropped key is a
 * distinct-work spend the ceiling never sees.
 */
export function mergeJsonbKey<Row>(plan: SqlOrmPlan<Row>, column: string, key: string): SqlOrmPlan<Row> {
  const ast = plan.ast;
  if (ast.kind !== "update") throw new Error(`expected an UPDATE plan, received ${ast.kind}`);
  const merge = new RawExpr({
    // `jsonb_build_object` is variadic-"any": it gives PostgreSQL nothing to
    // infer the parameter's type from, so the cast is part of the fragment —
    // the same shape the lease comparison's `::timestamptz` already carries
    // (`../ingest/run-store`).
    parts: [
      "coalesce(", new IdentifierRef(column), ", '{}'::jsonb) || jsonb_build_object(",
      param(key, { codecId: "pg/text@1" }), "::text, 1)",
    ],
    returns: { codecId: "pg/jsonb@1", nullable: false },
  });
  return planFromAst<Row>(ast.withSet({ ...ast.set, [column]: merge }), planContract());
}

/** The builder has no locking clause. Lock only the key here and read usage
 * in a subsequent statement with a fresh READ COMMITTED snapshot. */
export function lockLedgerPlan(query: CatalogPrisma, runId: string): SqlOrmPlan<{ run_id: string }> {
  return query.builder.public.catalog_runs.select("run_id")
    .where((fields, match) => match.raw`${fields.run_id} = (
      select run_id from public.catalog_runs where run_id = ${runId} and status = 'ledger' for update
    )`.returns("pg/bool@1"))
    .build();
}

/** Both UTC ledgers reserve a unique key against a fixed capacity atomically. */
export function reserveLedgerKey(
  query: CatalogPrisma,
  runId: string,
  workId: string,
  remaining: number,
): SqlOrmPlan<{ run_id: string }> {
  const update = query.builder.public.catalog_runs
    .update({})
    .where((fields, match) => match.and(
      match.eq(fields.run_id, runId),
      match.eq(fields.status, "ledger"),
      match.or(
        match.raw`${fields.published_versions} ? ${workId}::text`.returns("pg/bool@1"),
        match.raw`(select count(*) from jsonb_object_keys(${fields.published_versions})) < ${remaining}::int`.returns("pg/bool@1"),
      ),
    ))
    .returning("run_id")
    .build();
  return mergeJsonbKey(update, "published_versions", workId);
}
