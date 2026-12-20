import { rawSql } from '@prisma/orm-postgres/migration';

// Two targeted query indexes carry PostgreSQL sort/nulls semantics Prisma's
// contract IR cannot express: `rating DESC NULLS LAST` on popular bangumi and
// `(user_id, updated_at DESC, id DESC)` on saved_routes. The contract declares
// what schema verification can read; this operation installs the exact DDL and
// proves the sort/filter semantics in pg_catalog (same pattern as
// data-plane-indexes.ts).
const BANGUMI_POPULAR_INDEX = `CREATE INDEX "idx_bangumi_popular_e80ee398"
  ON "public"."bangumi" (rating DESC NULLS LAST)
  WHERE (points_count > 0)`;

const SAVED_ROUTES_USER_UPDATED_INDEX = `CREATE INDEX "idx_saved_routes_user_updated"
  ON "public"."saved_routes" (user_id, updated_at DESC, id DESC)`;

const INDEX_LOOKUP = (index: string) => `
  FROM pg_indexes
  WHERE schemaname = 'public' AND indexname = '${index}'`;

const BANGUMI_POPULAR_DEFINITION = `
  SELECT indexdef LIKE '%(rating DESC NULLS LAST)%' AND indexdef LIKE '%points_count > 0%' AS result${INDEX_LOOKUP('idx_bangumi_popular_e80ee398')}`;

const SAVED_ROUTES_DEFINITION = `
  SELECT indexdef LIKE '%(user_id, updated_at DESC, id DESC)%' AS result${INDEX_LOOKUP('idx_saved_routes_user_updated')}`;

export const PERF_QUERY_INDEXES = rawSql({
  id: 'perf-query-indexes',
  label: 'Create descending and nulls-last query indexes on bangumi and saved_routes',
  operationClass: 'additive',
  target: { id: 'postgres' },
  precheck: [],
  execute: [{
    description: 'create the popular bangumi partial descending nulls-last index',
    sql: BANGUMI_POPULAR_INDEX,
  }, {
    description: 'create the owner-scoped saved_routes descending index',
    sql: SAVED_ROUTES_USER_UPDATED_INDEX,
  }],
  postcheck: [{
    description: 'verify idx_bangumi_popular_e80ee398 orders rating DESC NULLS LAST where points_count > 0',
    sql: BANGUMI_POPULAR_DEFINITION,
  }, {
    description: 'verify idx_saved_routes_user_updated orders updated_at DESC, id DESC',
    sql: SAVED_ROUTES_DEFINITION,
  }],
});
