/** A refusal from Cloudflare's destinations endpoint fails the whole
 * `database-access` run that `database-access/logfire-export.ts` is part of.
 *
 * Each destination's upsert is the output its component registers, and the
 * Pulumi SDK turns a registered output that rejects into a failure of the
 * program's process — the failure that fails `pulumi up`. A `.catch` anywhere
 * on that path would turn the switch-on staging run into a green apply that
 * created nothing; this file is what goes red if one is added. The endpoint's
 * own error wording is pinned in topology-observability-destinations.test.ts.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { runLogfireExportProcess } from "./testing/logfire-export.ts";

const SWITCHED_ON = { logfireExportEnabled: "true", logfireRegion: "eu" };

test("a refused create fails the run with Cloudflare's reason", () => {
  const refusal = { method: "POST", status: 400, messages: ["preflight export failed: the receiver answered 401"] };
  const result = runLogfireExportProcess("staging", SWITCHED_ON, { refusal });
  assert.notEqual(result.status, 0, "the run must fail, not finish green");
  assert.match(result.stderr, /Cloudflare refused to create destination animichi-staging-logfire-\w+ \(HTTP 400\)/);
  assert.match(result.stderr, /the receiver answered 401/);
  assert.doesNotMatch(result.stdout + result.stderr, /token-fixture/);
});

test("a refused list fails the run before anything is created", () => {
  const refusal = { method: "GET", status: 403, messages: ["Authentication error"] };
  const result = runLogfireExportProcess("staging", SWITCHED_ON, { refusal });
  assert.notEqual(result.status, 0, "the run must fail, not finish green");
  assert.match(result.stderr, /needs the Workers Observability Write permission/);
});
