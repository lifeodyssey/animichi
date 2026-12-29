/**
 * What stops a deploy, and what a finished one is checked for. How a deploy
 * could go wrong without these: the egress address is not the one the upstream
 * allowlisted; the app has no public address, so nothing can reach it (flyctl
 * allocates one on a first deploy only to an app with no address at all, and
 * this app already holds its egress pair); a second machine runs; the deploy
 * lands on the daily catalog run; a message prints the address into a public log.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findingsAfterDeploy, findingsBeforeDeploy } from "../deploy/deploy-findings.ts";
import type { FlyApp } from "../deploy/fly-app.ts";

const EXPECTED = "192.0.2.10";
const QUIET = new Date("2026-12-08T10:00:00Z");
const EGRESS = [
  { address: EXPECTED, type: "egress_v4" },
  { address: "2001:db8::1", type: "egress_v6" },
];
const PUBLIC = { address: "198.51.100.7", type: "shared_v4" };
const MACHINE = { image: "registry.fly.io/egress@sha256:abc" };

/** A deployed app with nothing wrong, changed where a test says so. */
function makeFlyApp(change: Partial<FlyApp> = {}): FlyApp {
  return { addresses: [...EGRESS, PUBLIC], machines: [MACHINE], ...change };
}

void describe("findingsBeforeDeploy", () => {
  void it("finds nothing on a deployed app", () => {
    assert.deepEqual(findingsBeforeDeploy(makeFlyApp(), EXPECTED, QUIET), []);
  });

  void it("finds nothing on an app that has no machine yet", () => {
    assert.deepEqual(findingsBeforeDeploy(makeFlyApp({ machines: [] }), EXPECTED, QUIET), []);
  });

  void it("refuses an app with no public IPv4 address and says how to add one", () => {
    const [finding, ...others] = findingsBeforeDeploy(makeFlyApp({ addresses: EGRESS }), EXPECTED, QUIET);
    assert.match(finding ?? "", /fly ips allocate-v4 --shared --app animichi-anitabi-egress/);
    assert.deepEqual(others, []);
  });

  void it("does not take a public IPv6 address for a way in: the runner that checks the service has none", () => {
    const addresses = [...EGRESS, { address: "2001:db8::2", type: "v6" }];
    assert.equal(findingsBeforeDeploy(makeFlyApp({ addresses }), EXPECTED, QUIET).length, 1);
  });

  void it("refuses a second machine, which a deploy would keep", () => {
    const [finding] = findingsBeforeDeploy(makeFlyApp({ machines: [MACHINE, MACHINE] }), EXPECTED, QUIET);
    assert.match(finding ?? "", /fly scale count 1/);
  });

  const hours = [["05:49", 0], ["05:50", 1], ["06:29", 1], ["06:30", 0]] as const;
  for (const [time, found] of hours) {
    void it(`finds ${String(found)} at ${time} UTC, around the daily catalog run`, () => {
      const now = new Date(`2026-12-08T${time}:00Z`);
      assert.equal(findingsBeforeDeploy(makeFlyApp(), EXPECTED, now).length, found);
    });
  }

  void it("reports every finding at once", () => {
    const app = makeFlyApp({ addresses: [], machines: [MACHINE, MACHINE] });
    assert.equal(findingsBeforeDeploy(app, EXPECTED, new Date("2026-12-08T06:00:00Z")).length, 4);
  });
});

void describe("findingsBeforeDeploy with the daily window override", () => {
  const BUSY = new Date("2026-12-08T06:00:00Z");
  const allowBusyWindow = { allowBusyWindow: true };

  void it("skips only the daily window finding when the override is allowed", () => {
    assert.equal(findingsBeforeDeploy(makeFlyApp(), EXPECTED, BUSY).length, 1);
    assert.deepEqual(findingsBeforeDeploy(makeFlyApp(), EXPECTED, BUSY, allowBusyWindow), []);
  });

  void it("still refuses a wrong egress address when the override is allowed", () => {
    const app = makeFlyApp({ addresses: [{ address: "192.0.2.11", type: "egress_v4" }, PUBLIC] });
    const findings = findingsBeforeDeploy(app, EXPECTED, BUSY, allowBusyWindow);
    assert.equal(findings.length, 1);
    assert.match(findings[0] ?? "", /egress IPv4 address/);
  });

  void it("still refuses a missing public IPv4 when the override is allowed", () => {
    const app = makeFlyApp({ addresses: EGRESS });
    const findings = findingsBeforeDeploy(app, EXPECTED, BUSY, allowBusyWindow);
    assert.equal(findings.length, 1);
    assert.match(findings[0] ?? "", /fly ips allocate-v4 --shared/);
  });

  void it("still refuses more than one machine when the override is allowed", () => {
    const app = makeFlyApp({ machines: [MACHINE, MACHINE] });
    const findings = findingsBeforeDeploy(app, EXPECTED, BUSY, allowBusyWindow);
    assert.equal(findings.length, 1);
    assert.match(findings[0] ?? "", /fly scale count 1/);
  });
});

void describe("the egress address", () => {
  const changed = [
    ["is another address", [{ address: "192.0.2.11", type: "egress_v4" }]],
    ["is gone", []],
    ["has a second one beside it, which Fly would pick at random", [...EGRESS, { address: "192.0.2.11", type: "egress_v4" }]],
    ["is held as a public address instead", [{ address: EXPECTED, type: "v4" }]],
  ] as const;
  for (const [what, egress] of changed) {
    void it(`is a finding before and after a deploy when it ${what}`, () => {
      const app = makeFlyApp({ addresses: [...egress, PUBLIC] });
      assert.equal(findingsBeforeDeploy(app, EXPECTED, QUIET).length, 1);
      assert.equal(findingsAfterDeploy(app, EXPECTED).length, 1);
    });
  }

  for (const unset of [undefined, ""]) {
    void it(`is a finding when the expected one is ${JSON.stringify(unset)}`, () => {
      assert.match(findingsAfterDeploy(makeFlyApp(), unset)[0] ?? "", /ANITABI_EGRESS_EXPECTED_IPV4/);
    });
  }
});

void describe("findingsAfterDeploy", () => {
  void it("finds nothing on a deployed app", () => {
    assert.deepEqual(findingsAfterDeploy(makeFlyApp(), EXPECTED), []);
  });

  for (const machines of [[], [MACHINE, MACHINE]]) {
    void it(`reports ${String(machines.length)} machines: the service runs on one`, () => {
      assert.equal(findingsAfterDeploy(makeFlyApp({ machines }), EXPECTED).length, 1);
    });
  }
});

void it("no finding names an address: these are read in a public log", () => {
  const app = makeFlyApp({ addresses: [{ address: "192.0.2.11", type: "egress_v4" }], machines: [MACHINE, MACHINE] });
  const findings = [...findingsBeforeDeploy(app, EXPECTED, QUIET), ...findingsAfterDeploy(app, EXPECTED)];
  assert.equal(findings.length, 5);
  assert.doesNotMatch(findings.join("\n"), /\d+\.\d+\.\d+\.\d+|2001:db8/);
});
