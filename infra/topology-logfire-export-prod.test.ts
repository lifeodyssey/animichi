/** What `database-access/logfire-export.ts` sends when prod turns the export
 * on: two Workers Observability destinations pointed at Logfire.
 *
 * Two different credentials travel in these requests and must not trade places:
 * the Cloudflare API token authenticates the request as a bearer, and the
 * Logfire write token is the destination's own `Authorization` header, sent
 * raw because Logfire takes the token without a scheme. Nothing of either may
 * reach Pulumi state. The staging run pins the same contract for staging's
 * destinations in topology-logfire-export-staging.test.ts.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL, fileURLToPath } from "node:url";
import {
  buildLogfireExport,
  CLOUDFLARE_TOKEN_FIXTURE,
  DESTINATION_TYPE,
  LOGFIRE_TOKEN_FIXTURE,
} from "./testing/logfire-export.ts";

const run = await buildLogfireExport("prod", { logfireExportEnabled: "true", logfireRegion: "us" });
const created = run.requests.filter((request) => request.method === "POST");
const createdBody = (name: string) => created.find((request) => (request.body as { name: string }).name === name)?.body;

// The two destinations upsert concurrently, so only the counts are fixed here;
// list-before-create for one destination is pinned in
// topology-observability-destinations.test.ts.
test("an empty account gets each destination created once: two lists, two creates, no update", () => {
  assert.deepEqual(run.requests.map((request) => request.method).sort(), ["GET", "GET", "POST", "POST"]);
});

test("the traces destination carries its dataset, the region's traces URL and the raw Logfire token", () => {
  assert.deepEqual(createdBody("animichi-prod-logfire-traces"), {
    name: "animichi-prod-logfire-traces",
    enabled: true,
    configuration: {
      type: "logpush",
      logpushDataset: "opentelemetry-traces",
      url: "https://logfire-us.pydantic.dev/v1/traces",
      headers: { Authorization: LOGFIRE_TOKEN_FIXTURE },
    },
  });
});

test("the logs destination carries its dataset, the region's logs URL and the raw Logfire token", () => {
  assert.deepEqual(createdBody("animichi-prod-logfire-logs"), {
    name: "animichi-prod-logfire-logs",
    enabled: true,
    configuration: {
      type: "logpush",
      logpushDataset: "opentelemetry-logs",
      url: "https://logfire-us.pydantic.dev/v1/logs",
      headers: { Authorization: LOGFIRE_TOKEN_FIXTURE },
    },
  });
});

test("no create skips Cloudflare's preflight export, the one live test that Logfire accepts the data", () => {
  assert.deepEqual(created.filter((request) => "skipPreflightCheck" in (request.body as object)), []);
});

test("every request authenticates with the Cloudflare token as a bearer, never with the Logfire token", () => {
  const schemes = new Set(run.requests.map((request) => request.authorization));
  assert.deepEqual([...schemes], [`Bearer ${CLOUDFLARE_TOKEN_FIXTURE}`]);
});

test("state records only Cloudflare's slugs: the components take no input", () => {
  const components = run.resources.filter((resource) => resource.type === DESTINATION_TYPE);
  assert.deepEqual(components.map((component) => component.inputs), [{}, {}]);
  assert.deepEqual([...run.slugs].sort(), ["animichi-prod-logfire-logs-slug", "animichi-prod-logfire-traces-slug"]);
});

test("the prod stack's config turns the export on against the US region", () => {
  // The YAML is the only thing standing between this program and a silent
  // no-op on the production apply: the keys are plain config, so a line that
  // drifted or vanished fails nothing at build time — only here.
  const yaml = readFileSync(fileURLToPath(new URL("./database-access/Pulumi.prod.yaml", import.meta.url)), "utf8");
  assert.match(yaml, /^ {2}animichi-neon-secrets:logfireExportEnabled: true$/m);
  assert.match(yaml, /^ {2}animichi-neon-secrets:logfireRegion: us$/m);
});
