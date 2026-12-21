import assert from "node:assert/strict";
import { test } from "node:test";
import { dropCleanDatabase } from "@animichi/test-postgres";
import postgresServerless from "@prisma/orm-postgres/serverless";
import { contractFromJson } from "@prisma/orm-postgres/static";
import { geographyRuntimeDescriptor } from "@animichi/prisma-geography/runtime";
import contractJson from "../src/contract.json" with { type: "json" };
import type { Contract } from "../src/contract.d.ts";
import { cleanTarget } from "./clean-target.ts";
import { cluster } from "./postgres.ts";
import { migrate } from "./prisma-migration.ts";

/**
 * The perf_query_indexes migration's one promise: the three indexes are used
 * by the reads they were built for, under the planner mode production actually
 * runs. Both reads the migration names are parameterized prepared statements,
 * and a PostgreSQL generic plan can never prove a parameter satisfies a static
 * partial-index predicate — a partial copy of these indexes serves nothing.
 * This suite therefore explains each production query shape, as the ORM
 * compiles it to SQL, inside a database migrated by the real chain, with
 * `plan_cache_mode = force_generic_plan` and true prepared statements, and
 * asserts the plan names the index rather than a sequential scan.
 */

/** The shapes production sends, compiled through the same ORM contract builder:
 * scan.ts's admission recovery scan, popular-bangumi.ts's popular read and
 * neon-saved-route-repo.ts's owner list. The SQL text is compiled HERE rather
 * than copied, so a drift in what the ORM emits drifts the test with it. */
function productionSql(): { label: string; index: string; prepare: string; execute: string }[] {
  const contract = contractFromJson<Contract>(contractJson);
  const client = postgresServerless({ contract, extensions: [geographyRuntimeDescriptor] });
  // The scan shape explained here is the paginated one production actually
  // sends: scan.ts walks the table through `.cursor({ id: afterId })`, so
  // every page after the first carries the continuation predicate `id > $n`.
  // It is also the shape the index exists for: the first page is small for
  // any distribution, while the pages that follow are where scanning settles.
  const scan = client.sql.public.agent_admissions
    .select("id", "session_id")
    .where((fields, match) => match.and(
      match.eq(fields.session_id, "s-1"), match.eq(fields.kind, "selection"), match.in(fields.state, ["pending", "accepted"]),
      match.gt(fields.id, "00000000-0000-0000-0000-000000000000"),
    ))
    .orderBy("id").limit(50).build();
  const popular = client.sql.public.bangumi
    .select("id", "title", "rating")
    .where((fields, match) => match.gt(fields.points_count, 0))
    .orderBy((fields) => fields.rating, { direction: "desc", nulls: "last" })
    .limit(8).build();
  const saved = client.sql.public.saved_routes
    .select("id", "user_id")
    .where((fields, match) => match.eq(fields.user_id, "u-1"))
    .orderBy("updated_at", { direction: "desc" })
    .orderBy("id", { direction: "desc" }).build();
  const compiled = (plan: unknown) => client.toSql(plan as never);
  return [
    {
      label: "agent_admissions recovery scan",
      index: "agent_admissions_session_pending",
      prepare: `PREPARE scan_q(text,text,text,text,uuid) AS ${compiled(scan).sql}`,
      execute: "EXECUTE scan_q('s-1','selection','pending','accepted','00000000-0000-0000-0000-000000000000')",
    },
    {
      label: "bangumi popular read",
      index: "idx_bangumi_popular",
      prepare: `PREPARE pop_q(int) AS ${compiled(popular).sql}`,
      execute: "EXECUTE pop_q(0)",
    },
    {
      label: "saved_routes owner list",
      index: "idx_saved_routes_user_updated",
      prepare: `PREPARE saved_q(text) AS ${compiled(saved).sql}`,
      execute: "EXECUTE saved_q('u-1')",
    },
  ];
}

/** Enough rows of the shape production reads, so the planner's choice is
 * earned rather than forced: a seq scan is not inherently wrong on an empty
 * table, and a test that only passes because the table is empty proves nothing. */
async function seed(client: { query(sql: string): Promise<unknown> }): Promise<void> {
  // agent_admissions references pi_sessions; a thousand sessions are the parents for the admissions below.
  const sessionRows: string[] = [];
  for (let i = 0; i < 1000; i += 1) {
    sessionRows.push(`('s-${String(i)}', jsonb_build_object('id', 's-${String(i)}'))`);
  }
  await client.query(`INSERT INTO pi_sessions (id, metadata) VALUES ${sessionRows.join(",")}`);
  // Ten thousand settled admissions over a thousand sessions — the background
  // cardinality production has — plus one crashed session whose recovery scan
  // is the read the index serves: two thousand rows, mostly still pending or
  // accepted, all belonging to "s-1". Scanning it through anything less than
  // the (session_id, kind, id) ordering means a sort of everything it owns.
  const admissions: string[] = [];
  for (let i = 0; i < 10000; i += 1) {
    admissions.push(`('s-${String((i % 999) + 1)}', 'bg-${String(i).padStart(6, "0")}', 'selection', 'identity-bg-${String(i)}', 'anon', 'digest-bg-${String(i)}', 'settled', '{}'::jsonb, now())`);
  }
  for (let i = 0; i < 2000; i += 1) {
    const state = i % 2 === 0 ? "pending" : "accepted";
    admissions.push(`('s-1', 'hot-${String(i).padStart(6, "0")}', 'selection', 'identity-hot-${String(i)}', 'anon', 'digest-hot-${String(i)}', '${state}', '{}'::jsonb, now())`);
  }
  await client.query(`INSERT INTO agent_admissions (session_id, client_message_id, kind, identity_id, payer, request_digest, state, selection_request, created_at) VALUES ${admissions.join(",")}`);
  const bangumi: string[] = [];
  for (let i = 0; i < 3000; i += 1) {
    bangumi.push(`('b-${String(i)}', 't${String(i)}', ${String((i % 100) / 10)}, ${String(i % 3 === 0 ? 0 : (i % 50) + 1)})`);
  }
  await client.query(`INSERT INTO bangumi (id, title, rating, points_count) VALUES ${bangumi.join(",")}`);
  // Heavy owners: two hundred routes each for a thousand owners. Sorting a
  // handful of rows costs nothing either way, so a light-owner table would let
  // the narrower equality index win on noise; the ordering index earns its
  // place exactly where production needs it — owners whose list is long.
  const routes: string[] = [];
  for (let u = 0; u < 1000; u += 1) {
    for (let r = 0; r < 200; r += 1) {
      routes.push(`(ARRAY[]::text[], 'u-${String(u)}', 'draft', now() - interval '1 minute' * ${String(u * 200 + r)})`);
    }
  }
  await client.query(`INSERT INTO saved_routes (point_ids, user_id, status, updated_at) VALUES ${routes.join(",")}`);
  await client.query("ANALYZE agent_admissions; ANALYZE bangumi; ANALYZE saved_routes");
}

void test("the three perf indexes serve the production reads under force_generic_plan, never a sequential scan", async () => {
  const { dsn, client, name } = await cleanTarget("perf_index_explain");
  try {
    await migrate(dsn);
    await seed(client);
    await client.query("SET plan_cache_mode = force_generic_plan");
    for (const { label, index, prepare, execute } of productionSql()) {
      await client.query(prepare);
      const { rows } = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN (COSTS OFF) ${execute}`);
      const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
      assert.match(plan, new RegExp(index), `${label}: plan must use ${index}\n${plan}`);
      assert.doesNotMatch(plan, /Seq Scan/, `${label}: generic plan must not fall back to a sequential scan\n${plan}`);
    }
  } finally {
    await client.end();
    await dropCleanDatabase(cluster.adminDsn, name);
  }
});
