/** The switch in front of `database-access/logfire-export.ts`: the Logfire
 * export destinations exist only when the staging stack turns
 * `logfireExportEnabled` on.
 *
 * Off is the state the program merges in, so off must leave `pulumi up` exactly
 * as it was: no destination declared, no request to Cloudflare (not even the
 * list), and no region required. Production never reads the switch at all. The
 * switched-on staging run is the control that makes every "nothing was sent"
 * below mean something: the same harness, one setting apart, does send.
 *
 * Each configuration loads the program in its own process, because the program
 * reads its config at import time.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

interface Report {
  requests: string[];
  destinations: string[];
}

const BOTH_DESTINATIONS = ["animichi-staging-logfire-logs", "animichi-staging-logfire-traces"];

/** Builds one configuration and prints a one-line report: methods sent, destinations declared. */
const REPORTING_PROGRAM = `import { buildLogfireExport, DESTINATION_TYPE } from "./testing/logfire-export.ts";
  const [stack, settings, mode] = process.argv.slice(1);
  const run = await buildLogfireExport(stack, JSON.parse(settings), { dryRun: mode === "preview" });
  console.log(JSON.stringify({
    requests: run.requests.map((request) => request.method),
    destinations: run.resources.filter((r) => r.type === DESTINATION_TYPE).map((r) => r.name).sort(),
  }));`;

function runProgram(stack: string, settings: Record<string, string>, mode = "update") {
  const args = ["--input-type=module", "--eval", REPORTING_PROGRAM, stack, JSON.stringify(settings), mode];
  return spawnSync(process.execPath, args, { cwd: new URL(".", import.meta.url), encoding: "utf8" });
}

function report(stack: string, settings: Record<string, string>, mode = "update"): Report {
  const result = runProgram(stack, settings, mode);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "");
}

test("control: staging with the switch on lists, then creates, both destinations", () => {
  const sent = report("staging", { logfireExportEnabled: "true", logfireRegion: "eu" });
  assert.deepEqual(sent.destinations, BOTH_DESTINATIONS);
  assert.deepEqual(sent.requests.sort(), ["GET", "GET", "POST", "POST"]);
});

test("the switched-on run prints nothing of its own, so no response or token reaches the CD log", () => {
  const result = runProgram("staging", { logfireExportEnabled: "true", logfireRegion: "eu" });
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split("\n");
  assert.equal(lines.length, 1, "only the report line this test prints");
  assert.equal(JSON.parse(lines[0] ?? "").requests.length, 4, "the run did send its requests");
  assert.doesNotMatch(result.stdout + result.stderr, /token-fixture/);
});

test("staging with the switch unset declares nothing, sends nothing and needs no region", () => {
  assert.deepEqual(report("staging", {}), { requests: [], destinations: [] });
});

test("staging with the switch false declares nothing, sends nothing and needs no region", () => {
  assert.deepEqual(report("staging", { logfireExportEnabled: "false" }), { requests: [], destinations: [] });
});

test("production declares nothing even with the switch on and a region set", () => {
  const sent = report("prod", { logfireExportEnabled: "true", logfireRegion: "us" });
  assert.deepEqual(sent, { requests: [], destinations: [] });
});

test("a preview with the switch on shows both destinations and sends nothing", () => {
  const sent = report("staging", { logfireExportEnabled: "true", logfireRegion: "us" }, "preview");
  assert.deepEqual(sent, { requests: [], destinations: BOTH_DESTINATIONS });
});

test("the switch on without a region fails with a sentence naming the key and its values", () => {
  const result = runProgram("staging", { logfireExportEnabled: "true" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /logfireRegion must name the Logfire project's region: us or eu/);
});

test("an unknown region fails instead of pointing the export at a host that does not exist", () => {
  const result = runProgram("staging", { logfireExportEnabled: "true", logfireRegion: "ap" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /logfireRegion must be us or eu, not ap/);
});
