/** Every store secret a production Worker binds, against the secrets the
 * production stack creates.
 *
 * Wrangler resolves each `secret_name` against the store when it publishes, so a
 * bound name nothing creates fails the production release, and a created name
 * nothing binds is a live credential without a reader. Both are invisible until
 * then: the two halves are strings in different programs. The other contracts
 * pin each half alone — which Worker binds what
 * (`topology-runtime-secret-bindings.test.ts`), what the stack creates
 * (`topology-database-access-store-secrets-prod.test.ts`) — and this one joins
 * them, for all four Workers at once.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "smol-toml";
import { ofType } from "./testing/harness.ts";
import { buildDatabaseAccess } from "./testing/database-access.ts";

const STORE_SECRET_TYPE = "cloudflare:index/secretsStoreSecret:SecretsStoreSecret";
const WORKERS = ["api", "catalog", "migrator", "users"];

// A type alias, not an interface: see StoreBinding in topology-runtime-secret-bindings.test.ts.
type WranglerToml = { env: { production: { secrets_store_secrets: { secret_name: string }[] } } };

/** The store names a Worker's production environment binds. */
function boundNames(worker: string): string[] {
  const source = readFileSync(new URL(`../workers/${worker}/wrangler.toml`, import.meta.url), "utf8");
  return (parse(source) as WranglerToml).env.production.secrets_store_secrets.map((binding) => binding.secret_name);
}

// The committed production stack sets none of the optional Auth keys.
const built = await buildDatabaseAccess("prod", {});

test("the production stack creates exactly the store secrets the production Workers bind", () => {
  const created = ofType(built, STORE_SECRET_TYPE).map((secret) => String(secret.inputs.name));
  assert.deepEqual(WORKERS.flatMap(boundNames).sort(), created.sort());
});
