/**
 * The checks the deploy workflow runs around its deploy, as it runs them: plain
 * `node`, no installed dependency, and `flyctl` on the PATH. The PATH holds
 * nothing but a stand-in, so no test here can reach a real one. Its name is the
 * only one the workflow's setup action installs: `fly` is an alias other
 * installers add.
 *
 * How they could fail: node cannot run the file without a loader; a finding
 * exits 0 and the deploy goes ahead; the image to return to is not recorded, or
 * is recorded for a deploy that was refused; what flyctl says on its way out, an
 * address perhaps, reaches the public log.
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

/** Loaded ahead of a check: every request gets this answer, nothing is sent, and no pause is waited out. */
function serviceAnswering(status: number, refusal: string): string {
  return "data:text/javascript,import timers from 'node:timers/promises'; import { syncBuiltinESMExports } from 'node:module';"
    + "timers.setTimeout = async () => {}; syncBuiltinESMExports();"
    + `globalThis.fetch = async () => new Response('', { status: ${String(status)}, headers: { 'x-egress-refusal': '${refusal}' } });`;
}

/** Loaded ahead of a check: the clock reads an hour a deploy may run in. */
const QUIET_CLOCK = "data:text/javascript,"
  + "import { mock } from 'node:test'; mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 8, 10) });";

/** Loaded ahead of a check: the clock reads inside the daily catalog run window. */
const BUSY_CLOCK = "data:text/javascript,"
  + "import { mock } from 'node:test'; mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 8, 6) });";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "egress-deploy-"));
  writeFileSync(join(directory, "output"), "");
});

afterEach(() => {
  rmSync(directory, { recursive: true });
});

/** A `flyctl` that answers `ips list` and `machine list` and refuses anything else. */
function standInFlyctl(ips: unknown[], machines: unknown[]): void {
  installFlyctl(`case "$*" in
  "ips list --app animichi-anitabi-egress --json") echo '${JSON.stringify(ips)}' ;;
  "machine list --app animichi-anitabi-egress --json") echo '${JSON.stringify(machines)}' ;;
  *) exit 64 ;;
esac`);
}

function installFlyctl(script: string): void {
  writeFileSync(join(directory, "flyctl"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(directory, "flyctl"), 0o755);
}

function run(check: string, preload = QUIET_CLOCK, overrides: Record<string, string> = {}): SpawnSyncReturns<string> {
  const base = { PATH: directory, ANITABI_EGRESS_EXPECTED_IPV4: EXPECTED, GITHUB_OUTPUT: join(directory, "output") };
  const env = { ...base, ...overrides };
  return spawnSync(process.execPath, ["--import", preload, join(DEPLOY, check)], { env, encoding: "utf8" });
}

function recorded(): string {
  return readFileSync(join(directory, "output"), "utf8");
}

void describe("check-before-deploy", () => {
  void it("passes a deployed app and records the image it runs", () => {
    standInFlyctl([EGRESS, PUBLIC], [MACHINE]);
    assert.equal(run("check-before-deploy.ts").status, 0);
    assert.equal(recorded(), "previous_image=registry.fly.io/egress@sha256:abc\n");
  });

  void it("passes a first deploy, which has no image to return to", () => {
    standInFlyctl([EGRESS, PUBLIC], []);
    assert.equal(run("check-before-deploy.ts").status, 0);
    assert.equal(recorded(), "previous_image=\n");
  });

  void it("refuses with the reason when the app cannot be reached, and records no image", () => {
    standInFlyctl([EGRESS], [MACHINE]);
    const check = run("check-before-deploy.ts");
    assert.equal(check.status, 1);
    assert.match(check.stdout, /^::error::.*fly ips allocate-v4 --shared/m);
    assert.equal(recorded(), "");
  });

  void it("refuses when Fly cannot be asked", () => {
    const check = run("check-before-deploy.ts");
    assert.equal(check.status, 1);
    assert.match(check.stderr, /flyctl ips list failed/);
  });

  void it("keeps what a failing flyctl printed out of the log", () => {
    installFlyctl(`echo ${EXPECTED}; echo ${EXPECTED} >&2; exit 1`);
    const check = run("check-before-deploy.ts");
    assert.match(check.stderr, /flyctl ips list failed/);
    assert.ok(!`${check.stdout}${check.stderr}`.includes(EXPECTED));
  });
});

void describe("check-before-deploy during the daily window", () => {
  void it("refuses the daily window unless the override is exactly true", () => {
    standInFlyctl([EGRESS, PUBLIC], [MACHINE]);
    const check = run("check-before-deploy.ts", BUSY_CLOCK);
    assert.equal(check.status, 1);
    assert.match(check.stdout, /^::error::.*05:50 and 06:30 UTC/m);
    assert.equal(recorded(), "");
  });

  void it("skips the daily window when the override is exactly true", () => {
    standInFlyctl([EGRESS, PUBLIC], [MACHINE]);
    const check = run("check-before-deploy.ts", BUSY_CLOCK, { ALLOW_DEPLOY_DURING_BUSY_WINDOW: "true" });
    assert.equal(check.status, 0);
    assert.equal(recorded(), "previous_image=registry.fly.io/egress@sha256:abc\n");
  });

  for (const value of ["false", "", " true", "true ", "TRUE", "1", "yes"]) {
    void it(`does not read ${JSON.stringify(value)} as the override`, () => {
      standInFlyctl([EGRESS, PUBLIC], [MACHINE]);
      const check = run("check-before-deploy.ts", BUSY_CLOCK, { ALLOW_DEPLOY_DURING_BUSY_WINDOW: value });
      assert.equal(check.status, 1);
      assert.equal(recorded(), "");
    });
  }

  void it("keeps the address check with the override enabled", () => {
    standInFlyctl([{ Address: "192.0.2.11", Type: "egress_v4" }, PUBLIC], [MACHINE]);
    const check = run("check-before-deploy.ts", BUSY_CLOCK, { ALLOW_DEPLOY_DURING_BUSY_WINDOW: "true" });
    assert.equal(check.status, 1);
    assert.match(check.stdout, /^::error::.*egress IPv4 address/m);
    assert.equal(recorded(), "");
  });
});

void describe("check-service-answers", () => {
  void it("passes a service that answers", () => {
    assert.equal(run("check-service-answers.ts", serviceAnswering(401, "auth")).status, 0);
  });

  void it("fails a service that does not, which is what returns it to the previous image", () => {
    const check = run("check-service-answers.ts", serviceAnswering(503, "configuration"));
    assert.equal(check.status, 1);
    assert.match(check.stdout, /^::error::the service did not answer/m);
  });
});

void describe("check-after-deploy", () => {
  void it("passes a deployed app", () => {
    standInFlyctl([EGRESS, PUBLIC], [MACHINE]);
    assert.equal(run("check-after-deploy.ts").status, 0);
  });

  void it("fails an app running two machines", () => {
    standInFlyctl([EGRESS, PUBLIC], [MACHINE, MACHINE]);
    const check = run("check-after-deploy.ts");
    assert.equal(check.status, 1);
    assert.match(check.stdout, /^::error::/m);
  });
});
