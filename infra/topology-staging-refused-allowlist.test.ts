/** An unusable `stagingAccessAllowedEmails` must stop the BUILD, quietly.
 *
 * The refusal's own shapes are unit-tested on the exported function in
 * `topology-staging-allowlist.test.ts`; this is the program-level half. The list
 * is a secret, so it is validated inside an `Output`, where a throw is no longer
 * an exception `buildStack` can reject with: it rejects the policy's
 * registration, and what stops the apply is the program dying of it. Each case
 * therefore builds the program in its own process and reads how that ended.
 *
 * What it printed on the way down matters as much: a failed apply prints it in a
 * public CD log, and the list is private addresses.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const BUILD_STAGING = `
  const { buildStack } = await import(process.argv[1]);
  await buildStack("staging", JSON.parse(process.argv[2]));
`;

/** Build the staging program over `allowlist`, the raw config value. */
function buildStagingOver(allowlist: string) {
  const harness = new URL("./testing/harness.ts", import.meta.url).href;
  const config = JSON.stringify({
    cloudflareAccountId: "acct",
    cloudflareZoneId: "zone",
    webRoutesEnabled: "true",
    stagingDomain: "staging.animichi.com",
    stagingAccessAllowedEmails: allowlist,
  });
  const args = ["--input-type=module", "--eval", BUILD_STAGING, harness, config];
  return spawnSync(process.execPath, args, { encoding: "utf8" });
}

test("a usable allowlist builds", () => {
  // The control: a child process that could not build anything would satisfy
  // every refusal below.
  const run = buildStagingOver('["owner@example.com"]');
  assert.equal(run.status, 0, run.stderr);
});

test("a staging stack with nobody on the allowlist refuses to build", () => {
  // An `allow` policy with no include rules is an application no human can open,
  // and the first person to find that out would be the owner, locked out.
  const run = buildStagingOver("[]");
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /stagingAccessAllowedEmails is empty/);
});

test("half an address refuses to build, and neither entry is printed", () => {
  const run = buildStagingOver('["owner@example.com", "half.address@"]');
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /stagingAccessAllowedEmails\[1\] is not an email address/);
  assert.doesNotMatch(run.stdout + run.stderr, /owner@|half\.address@/);
});

test("an address set over the whole list refuses to build, and is not printed", () => {
  // `pulumi config set` without `--path` stores the bare address under the key.
  // Both readers that would parse it say what they choked on: the SDK's
  // `ConfigTypeError` quotes the value, and so does V8's JSON `SyntaxError`.
  const run = buildStagingOver("owner@example.com");
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /stagingAccessAllowedEmails is not a list/);
  assert.doesNotMatch(run.stdout + run.stderr, /owner@/);
});
