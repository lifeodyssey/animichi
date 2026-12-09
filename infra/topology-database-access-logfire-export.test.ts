/** `database-access/index.ts`, the program CD applies, runs the Logfire export.
 *
 * The export's own tests load `logfire-export.ts` alone; this one loads the
 * whole program, so a lost import fails here instead of turning the switch-on
 * staging run into a green apply that created nothing.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildDatabaseAccess } from "./testing/database-access.ts";
import { CLOUDFLARE_TOKEN_FIXTURE, DESTINATION_TYPE } from "./testing/logfire-export.ts";
import { FakeDestinationsApi } from "./testing/observability-destinations-api.ts";

const api = new FakeDestinationsApi();
globalThis.fetch = api.fetch;
process.env.CLOUDFLARE_API_TOKEN = CLOUDFLARE_TOKEN_FIXTURE;
const built = await buildDatabaseAccess("staging", undefined, { logfireExportEnabled: "true", logfireRegion: "us" });
// Read before the import below: if index.ts had not loaded the export, that
// import would load it now, under the same mocks, and register the destinations
// itself — after this snapshot, where they cannot hide a lost import.
const declaredByIndex = built.map((resource) => resource);
// When index.ts did load it, this returns that same instance, whose upserts the
// requests test waits for.
const { logfireDestinations } = await import("./database-access/logfire-export.ts");
await Promise.all(logfireDestinations.map((destination) => new Promise((resolve) => destination.slug?.apply(resolve))));

test("the applied program declares the database roles and both Logfire destinations", () => {
  assert.ok(declaredByIndex.some((resource) => resource.type === "neon:index/role:Role"));
  assert.deepEqual(
    declaredByIndex.filter((resource) => resource.type === DESTINATION_TYPE).map((resource) => resource.name).sort(),
    ["animichi-staging-logfire-logs", "animichi-staging-logfire-traces"],
  );
});

test("the applied program upserts both destinations through the endpoint", () => {
  assert.deepEqual(api.requests.map((request) => request.method).sort(), ["GET", "GET", "POST", "POST"]);
});
