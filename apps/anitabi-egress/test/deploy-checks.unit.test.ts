/**
 * The checks the deploy workflow runs around `fly deploy`, as it runs them:
 * plain `node`, no installed dependency, and a `fly` on the PATH. The PATH holds
 * nothing but a stand-in, so no test here can reach a real `fly`.
 *
 * How they could fail: node cannot run the file without a loader; a finding
 * exits 0 and the deploy goes ahead; the image to return to is not recorded, or
 * is recorded for a deploy that was refused.
 */
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const DEPLOY = fileURLToPath(new URL("../deploy/", import.meta.url));
const EXPECTED = "192.0.2.10";
const EGRESS = { Address: EXPECTED, Type: "egress_v4" };
const PUBLIC = { Address: "198.51.100.7", Type: "shared_v4" };
const MACHINE = { id: "m", image_ref: { registry: "registry.fly.io", repository: "egress", digest: "sha256:abc" } };

/** Loaded ahead of a check: the service answers as a healthy one does, and nothing is sent. */
const HEALTHY_SERVICE = "data:text/javascript,"
  + "globalThis.fetch = async () => new Response('', { status: 401, headers: { 'x-egress-refusal': 'auth' } });";

/** Loaded ahead of a check: the clock reads an hour a deploy may run in. */
const QUIET_CLOCK = "data:text/javascript,"
  + "import { mock } from 'node:test'; mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 8, 10) });";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "egress-deploy-"));
  writeFileSync(join(directory, "output"), "");
});

afterEach(() => {
  rmSync(directory, { recursive: true });
});

/** A `fly` that answers `ips list` and `machine list` and refuses anything else. */
function standInFly(ips: unknown[], machines: unknown[]): void {
  const script = `#!/bin/sh
case "$*" in
  "ips list --app animichi-anitabi-egress --json") echo '${JSON.stringify(ips)}' ;;
  "machine list --app animichi-anitabi-egress --json") echo '${JSON.stringify(machines)}' ;;
  *) exit 64 ;;
esac
`;
  writeFileSync(join(directory, "fly"), script);
  chmodSync(join(directory, "fly"), 0o755);
}

function run(check: string, preload = QUIET_CLOCK): SpawnSyncReturns<string> {
  const env = { PATH: directory, ANITABI_EGRESS_EXPECTED_IPV4: EXPECTED, GITHUB_OUTPUT: join(directory, "output") };
  return spawnSync(process.execPath, ["--import", preload, join(DEPLOY, check)], { env, encoding: "utf8" });
}

function recorded(): string {
  return readFileSync(join(directory, "output"), "utf8");
}

void describe("check-before-deploy", () => {
  void it("passes a deployed app and records the image it runs", () => {
    standInFly([EGRESS, PUBLIC], [MACHINE]);
    assert.equal(run("check-before-deploy.ts").status, 0);
    assert.equal(recorded(), "previous_image=registry.fly.io/egress@sha256:abc\n");
  });

  void it("passes a first deploy, which has no image to return to", () => {
    standInFly([EGRESS, PUBLIC], []);
    assert.equal(run("check-before-deploy.ts").status, 0);
    assert.equal(recorded(), "previous_image=\n");
  });

  void it("refuses with the reason when the app cannot be reached, and records no image", () => {
    standInFly([EGRESS], [MACHINE]);
    const check = run("check-before-deploy.ts");
    assert.equal(check.status, 1);
    assert.match(check.stdout, /^::error::.*fly ips allocate-v4 --shared/m);
    assert.equal(recorded(), "");
  });

  void it("refuses when Fly cannot be asked", () => {
    const check = run("check-before-deploy.ts");
    assert.equal(check.status, 1);
    assert.match(check.stderr, /fly ips list failed/);
  });
});

void it("check-service-answers passes a service that answers", () => {
  assert.equal(run("check-service-answers.ts", HEALTHY_SERVICE).status, 0);
});

void describe("check-after-deploy", () => {
  void it("passes a deployed app", () => {
    standInFly([EGRESS, PUBLIC], [MACHINE]);
    assert.equal(run("check-after-deploy.ts").status, 0);
  });

  void it("fails an app running two machines", () => {
    standInFly([EGRESS, PUBLIC], [MACHINE, MACHINE]);
    const check = run("check-after-deploy.ts");
    assert.equal(check.status, 1);
    assert.match(check.stdout, /^::error::/m);
  });
});
