import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import contractJson from "../src/contract.json" with { type: "json" };

interface MigrationManifest {
  readonly from: string | null;
  readonly to: string;
}

interface MigrationOperation {
  readonly id: string;
  readonly execute?: readonly { readonly sql: string }[];
  readonly postcheck: readonly { readonly sql: string }[];
}

const migrationRoot = fileURLToPath(new URL("../migrations/app/", import.meta.url));
const baselineRoot = join(migrationRoot, "20260913T1711_data_plane_baseline");

async function baselineOperations(): Promise<readonly MigrationOperation[]> {
  return JSON.parse(await readFile(join(baselineRoot, "ops.json"), "utf8")) as MigrationOperation[];
}

function executedSql(operations: readonly MigrationOperation[]): string {
  return operations.flatMap(({ execute = [] }) => execute.map(({ sql }) => sql)).join("\n");
}

void test("the package owns one contiguous migration chain ending at the contract head", async () => {
  const names = (await readdir(migrationRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.equal(names.length, 6);
  const manifests = await Promise.all(names.map(async (name) => {
    const path = join(migrationRoot, name, "migration.json");
    return JSON.parse(await readFile(path, "utf8")) as MigrationManifest;
  }));
  const first = manifests[0];
  assert.ok(first);
  assert.equal(first.from, null);
  assert.match(first.to, /^[a-f0-9]{64}$/);
  for (let index = 1; index < manifests.length; index += 1) {
    assert.equal(manifests[index]?.from, manifests[index - 1]?.to);
  }
  assert.equal(manifests.at(-1)?.to, contractJson.storage.storageHash);
});

void test("the perf_query_indexes migration installs and proves the targeted query indexes", async () => {
  const opsPath = join(migrationRoot, "20261220T2326_perf_query_indexes", "ops.json");
  const operations = JSON.parse(await readFile(opsPath, "utf8")) as MigrationOperation[];
  const installed = operations.find(({ id }) => id === "perf-query-indexes");
  assert.ok(installed);
  const sql = [...(installed.execute ?? []), ...installed.postcheck].map((step) => step.sql).join("\n");
  assert.match(sql, /\(rating DESC NULLS LAST\)/);
  assert.match(sql, /\(user_id, updated_at DESC, id DESC\)/);
  // Both reads are parameterized prepared statements, and PostgreSQL's generic
  // plan can never prove a parameter satisfies a static partial predicate: the
  // indexes must NOT be partial, or they are dead for the production read.
  assert.doesNotMatch(sql, /points_count > 0/);
  assert.doesNotMatch(sql, /WHERE \(state IN/);
  const pendingSql = executedSql(operations);
  assert.match(pendingSql, /agent_admissions_session_pending/);
  assert.match(pendingSql, /\("session_id", "kind", "id"\)/);
  assert.doesNotMatch(pendingSql, /state IN \('pending', 'accepted'\)/);
  // The composite saved_routes index only serves the owner list once the
  // narrower equality index stops winning the generic-plan cost race: the
  // narrow index is redundant — its user_id equality prefix is the composite's
  // own first column — so the migration drops it.
  const sql2 = operations.map((op) => op.id).join("\n");
  assert.match(sql2, /dropIndex|drop-index|saved_routes_user\b/);
  assert.match(executedSql(operations), /DROP INDEX.*idx_saved_routes_user"?"?/i);
  // Create-before-drop deployment invariant: saved_routes must never spend
  // part of the migration without any user_id index, so the composite
  // replacement (inside perf-query-indexes) is created strictly before the
  // redundant narrow index is dropped.
  const order = operations.map((op) => op.id);
  const createCompositeAt = order.indexOf("perf-query-indexes");
  const dropNarrowAt = order.indexOf("dropIndex.saved_routes.idx_saved_routes_user");
  assert.ok(createCompositeAt >= 0, "composite index creation must be present");
  assert.ok(dropNarrowAt >= 0, "narrow index drop must be present");
  assert.ok(createCompositeAt < dropNarrowAt, `create-before-drop violated: composite created at ${String(createCompositeAt)}, narrow dropped at ${String(dropNarrowAt)}`);
});

void test("the baseline owns extension checks and no retired coordinate synchronizer", async () => {
  const operations = await baselineOperations();
  const extensions = operations.filter(({ id }) => id.startsWith("extension."));
  assert.deepEqual(extensions.map(({ id }) => id), ["extension.postgis", "extension.pgcrypto", "extension.pg_trgm", "extension.vector"]);
  assert.deepEqual(extensions.filter(({ postcheck }) => !postcheck.some(({ sql }) => sql.includes("extversion"))).map(({ id }) => id), []);
  assert.equal(executedSql(operations).includes("sync_points_coordinates"), false);
});

void test("the baseline installs and proves the two indexes schema verification cannot read", async () => {
  const operations = await baselineOperations();
  assert.equal(operations.some(({ id }) => id.startsWith("index.") && /trgm|work_source/.test(id)), false);
  const installed = operations.find(({ id }) => id === "data-plane-indexes");
  assert.ok(installed);
  const sql = [...(installed.execute ?? []), ...installed.postcheck].map((step) => step.sql).join("\n");
  assert.match(sql, /USING gin \(alias_normalized gin_trgm_ops\)/);
  assert.match(sql, /\(work_id, source, seq DESC\)/);
  assert.match(installed.postcheck[0]?.sql ?? "", /FROM pg_indexes[\s\S]*indexname = 'idx_location_aliases_trgm'/);
  assert.match(installed.postcheck[1]?.sql ?? "", /FROM pg_indexes[\s\S]*indexname = 'idx_raw_payload_history_work_source'/);
});
