import { rawSql } from '@prisma/orm-postgres/migration';

// Two targeted query indexes carry PostgreSQL sort/nulls semantics Prisma's
// contract IR cannot express: `rating DESC NULLS LAST` on popular bangumi and
// `(user_id, updated_at DESC, id DESC)` on saved_routes. The contract declares
// what schema verification can read; this operation installs the exact DDL and
// proves the sort/filter semantics in pg_catalog (same pattern as
// data-plane-indexes.ts).
//
// The bangumi index is deliberately NOT partial. The read it serves is issued
// as a parameterized prepared statement (`points_count > $1`), and
// PostgreSQL's generic plan cannot prove a parameter satisfies a static
// partial predicate — a partial copy of this index is a dead index for the
// production read (verified with EXPLAIN under `SET plan_cache_mode =
// force_generic_plan`). bangumi's total row count makes the unfiltered index
// cheap.
//
// The saved_routes composite replaces the narrower `idx_saved_routes_user`
// (dropped by this same migration): its user_id prefix serves every equality
// lookup the narrow index served, and under the generic plan the narrow index
// would otherwise win the cost race with a plain scan plus an in-memory sort,
// leaving the ordered composite a dead index.
const BANGUMI_POPULAR_INDEX = `CREATE INDEX "idx_bangumi_popular_fcb0b199"
  ON "public"."bangumi" (rating DESC NULLS LAST)`;

const SAVED_ROUTES_USER_UPDATED_INDEX = `CREATE INDEX "idx_saved_routes_user_updated"
  ON "public"."saved_routes" (user_id, updated_at DESC, id DESC)`;

const INDEX_LOOKUP = (index: string) => `
  FROM pg_indexes
  WHERE schemaname = 'public' AND indexname = '${index}'`;

const BANGUMI_POPULAR_DEFINITION = `
  SELECT indexdef LIKE '%(rating DESC NULLS LAST)%' AND indexdef NOT LIKE '%WHERE%' AS result${INDEX_LOOKUP('idx_bangumi_popular_fcb0b199')}`;

const SAVED_ROUTES_DEFINITION = `
  SELECT indexdef LIKE '%(user_id, updated_at DESC, id DESC)%' AS result${INDEX_LOOKUP('idx_saved_routes_user_updated')}`;

export const PERF_QUERY_INDEXES = rawSql({
  id: 'perf-query-indexes',
  label: 'Create descending and nulls-last query indexes on bangumi and saved_routes',
  operationClass: 'additive',
  target: { id: 'postgres' },
  precheck: [],
  execute: [{
    description: 'create the popular bangumi descending nulls-last index',
    sql: BANGUMI_POPULAR_INDEX,
  }, {
    description: 'create the owner-scoped saved_routes descending index',
    sql: SAVED_ROUTES_USER_UPDATED_INDEX,
  }],
  postcheck: [{
    description: 'verify idx_bangumi_popular_fcb0b199 orders rating DESC NULLS LAST without a partial predicate',
    sql: BANGUMI_POPULAR_DEFINITION,
  }, {
    description: 'verify idx_saved_routes_user_updated orders updated_at DESC, id DESC',
    sql: SAVED_ROUTES_DEFINITION,
  }],
});
