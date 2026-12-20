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
  const opsPath = join(migrationRoot, "20261219T1152_perf_query_indexes", "ops.json");
  const operations = JSON.parse(await readFile(opsPath, "utf8")) as MigrationOperation[];
  const installed = operations.find(({ id }) => id === "perf-query-indexes");
  assert.ok(installed);
  const sql = [...(installed.execute ?? []), ...installed.postcheck].map((step) => step.sql).join("\n");
  assert.match(sql, /\(rating DESC NULLS LAST\)/);
  assert.match(sql, /points_count > 0/);
  assert.match(sql, /\(user_id, updated_at DESC, id DESC\)/);
  const pendingSql = executedSql(operations);
  assert.match(pendingSql, /agent_admissions_session_pending/);
  assert.match(pendingSql, /\("session_id", "kind", "id"\)/);
  assert.match(pendingSql, /state IN \('pending', 'accepted'\)/);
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
