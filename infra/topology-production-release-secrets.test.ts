/** Every secret production's migrator binds exists by the time CD publishes it.
 *
 * Wrangler refuses to publish a Worker bound to a store secret that does not
 * exist, and the migrator is the first Worker a production release publishes. So
 * a first release depends on two files that never name each other: the names the
 * migrator's wrangler.toml binds, and the point in cd.yml's production job where
 * the stack that creates them has been applied.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { parse } from "smol-toml";
import { ofType, type Built } from "./testing/harness.ts";
import { buildDatabaseAccess } from "./testing/database-access.ts";

const STORE_SECRET = "cloudflare:index/secretsStoreSecret:SecretsStoreSecret";
const DATABASE_ACCESS = "release/foundation/infra/database-access";
const MIGRATOR = "release/migrator/wrangler.json";

interface Step {
  run?: string;
  with?: Record<string, unknown>;
}

const built: Built[] = await buildDatabaseAccess("prod");

function repositoryFile(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

/** The store secrets production's migrator is bound to. */
function boundSecrets(): string[] {
  const { env } = parse(repositoryFile("workers/migrator/wrangler.toml")) as unknown as {
    env: { production: { secrets_store_secrets: { secret_name: string }[] } };
  };
  return env.production.secrets_store_secrets.map((binding) => binding.secret_name);
}

/** The production job's steps up to the one that publishes the migrator. */
function stepsBeforeTheMigrator(): Step[] {
  const { jobs } = load(repositoryFile(".github/workflows/cd.yml")) as { jobs: Record<string, { steps: Step[] }> };
  const steps = jobs["promote-production"].steps;
  const publication = steps.findIndex((step) => step.run?.includes(MIGRATOR));
  assert.notEqual(publication, -1, "the production job publishes no migrator");
  return steps.slice(0, publication);
}

/** The store secrets that exist by then: the stack's, once a step has applied it. */
function createdSecrets(): string[] {
  const applies = stepsBeforeTheMigrator().filter(
    (step) => step.with?.command === "up" && step.with["work-dir"] === DATABASE_ACCESS,
  );
  return applies.flatMap(() => ofType(built, STORE_SECRET).map((secret) => String(secret.inputs.name)));
}

test("production's migrator is published after every secret it binds has been created", () => {
  const bound = boundSecrets();
  const created = createdSecrets();
  assert.notEqual(bound.length, 0);
  assert.deepEqual(bound.filter((name) => !created.includes(name)), []);
});
