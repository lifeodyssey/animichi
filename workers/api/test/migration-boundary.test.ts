import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { URL, fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string): string => readFileSync(`${ROOT}${path}`, "utf8");

// One authority owns the Neon data plane (#1636): the committed Prisma chain, whose identity is
// the contract's own `storage.storageHash`. What this pins is that the chain exists, that the
// runbook sends an operator to it, and — the part a text search would miss — that no second
// directory of `.sql` migrations has appeared beside it.
void test("the Prisma chain is the only Neon migration authority", () => {
  const chain = `${ROOT}packages/pi-session-neon/migrations/app`;
  const migrations = readdirSync(chain, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.notEqual(migrations.length, 0);
  for (const migration of migrations) {
    assert.ok(existsSync(`${chain}/${migration.name}/migration.json`), `${migration.name} has no manifest`);
  }
  assert.match(read("docs/ops/migrations.md"), /packages\/pi-session-neon\/migrations/);
  assert.deepEqual(readdirSync(ROOT).filter((entry) => entry === "migrations"), []);
});

void test("no worker maps the data plane with a schema of its own", () => {
  // Every worker, discovered rather than listed: a new service must not slip
  // past this boundary by not being enumerated. #1632 moved the users worker
  // onto Prisma and #1633 moved the catalog, so the expected set is now EMPTY —
  // the contract the chain generates is the only map of this data plane, and a
  // worker that grows a `src/db/schema.ts` is a finding whatever it holds.
  const workers = readdirSync(`${ROOT}workers`);
  const present = workers
    .map((worker) => `workers/${worker}/src/db/schema.ts`)
    .filter((path) => existsSync(`${ROOT}${path}`));
  assert.deepEqual(present.sort(), []);
});

// The workflow-shape halves of this file moved to the repository contract tests:
// a fact about a workflow asserted from the `api` package made its lane fail
// for a workflow's reasons and forced the Docker-backed suite on every workflow
// edit. `.github/test/cd-credentials.test.rb` now pins the migrator OIDC calls
// and the absence of database credentials, `.github/test/cd-migrations.test.rb`
// pins the apply path, and `.github/test/call-migrator-action.test.rb` pins the
// action that mints the token. What stays here is the boundary itself: who may
// migrate, and from what source.
//
// #1332: the deploy call returning is not the new bundle serving. The handshake
// waits on the schema identity the Worker itself reports before it POSTs
// anything, and treats the Worker's own `409 stale_prisma_bundle` as the same
// fact from the far side. With one migration authority there is one identity to
// wait for (#1634).
void test("the migration waits for the migrator to serve the selected identity", () => {
  const handshake = read("scripts/delivery/migrate-through-worker.sh");
  const poll = read("scripts/delivery/migrator-bundle.sh");
  assert.match(poll, /healthz/);
  assert.match(poll, /prismaTarget/);
  assert.match(handshake, /await_migrator_bundle/);
  assert.match(handshake, /stale_prisma_bundle/);
});

void test("README points operators to the migration runbook", () => {
  for (const path of ["README.md", "README.zh.md", "README.ja.md"]) {
    assert.match(read(path), /docs\/ops\/migrations\.md/);
  }
});
