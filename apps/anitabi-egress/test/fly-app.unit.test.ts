/**
 * What flyctl's `--json` output says about the app, read into the two facts a
 * deploy depends on. The fixtures carry the key names flyctl writes: its IP
 * address type has no JSON tags, so those keys are capitalised, and its machine
 * type has them, so those are not. Addresses are RFC 5737 documentation ones.
 *
 * How the reading could fail: lower-case keys read nothing and the address check
 * can never pass; an answer that is not what was asked for reads as "no
 * machines" or "no addresses"; an error message quotes the answer, and with it
 * the address, into a public log.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { flyAppFromJson } from "../deploy/fly-app.ts";

const IPS = JSON.stringify([{ ID: "", Address: "192.0.2.10", Type: "egress_v4", Region: "nrt" }]);
const MACHINES = JSON.stringify([{
  id: "machine",
  image_ref: { registry: "registry.fly.io", repository: "egress", tag: "deployment-1", digest: "sha256:abc" },
}]);

void describe("flyAppFromJson", () => {
  void it("reads each address with its type", () => {
    assert.deepEqual(flyAppFromJson(IPS, "[]").addresses, [{ address: "192.0.2.10", type: "egress_v4" }]);
  });

  void it("reads each machine's image by digest, so a return to it is that exact image", () => {
    assert.deepEqual(flyAppFromJson("[]", MACHINES).machines, [{ image: "registry.fly.io/egress@sha256:abc" }]);
  });

  for (const none of ["[]", "null"]) {
    void it(`reads ${none}, which is how Go writes a list of none`, () => {
      assert.deepEqual(flyAppFromJson(none, none), { addresses: [], machines: [] });
    });
  }

  const unusable = [
    ["is not JSON", "192.0.2.10 nrt"],
    ["is not a list", '{"Address":"192.0.2.10"}'],
    ["names its keys in lower case", '[{"address":"192.0.2.10","type":"egress_v4"}]'],
  ] as const;
  for (const [what, ips] of unusable) {
    void it(`refuses an address list that ${what}, without quoting it`, () => {
      assert.throws(() => flyAppFromJson(ips, "[]"), (error: Error) => !error.message.includes("192.0.2."));
    });
  }

  void it("refuses a machine list it cannot read rather than counting no machines", () => {
    assert.throws(() => flyAppFromJson("[]", '{"error":"unauthorized"}'));
    assert.throws(() => flyAppFromJson("[]", '[{"id":"machine"}]'));
  });
});
