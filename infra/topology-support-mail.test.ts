/** Production's support address with the intake switch on: mail is handed to a Worker.
 *
 * Separate files for the switch off (`topology-support-mail-switch-off.test.ts`) and
 * for a stack with no zone (`topology-support-mail-without-zone.test.ts`), because
 * `index.ts` builds at import time and a process can load it once — see
 * `testing/harness.ts`. That staging declares none of it is in
 * `topology-staging.test.ts`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStack, only, ofType, type Built } from "./testing/harness.ts";

const built: Built[] = await buildStack("prod", {
  cloudflareAccountId: "acct",
  cloudflareZoneId: "zone",
  supportMailRoutingEnabled: "true",
  supportMailWorker: "configured-intake",
});

const MAIL_DNS = "cloudflare:index/emailRoutingDns:EmailRoutingDns";
const ADDRESS = "cloudflare:index/emailRoutingAddress:EmailRoutingAddress";
const RULE = "cloudflare:index/emailRoutingRule:EmailRoutingRule";
const SENDING = "cloudflare:index/emailSendingSubdomain:EmailSendingSubdomain";
const DNS = "cloudflare:index/dnsRecord:DnsRecord";

test("Email Routing is enabled on the zone, and the zone is all it is told", () => {
  // Handed the apex as `name`, Cloudflare answers 422 "must be a subdomain"
  // (cloudflare/terraform-provider-cloudflare#5890): a root zone is the request
  // that names none.
  assert.deepEqual(only(built, MAIL_DNS).inputs, { zoneId: "zone" });
});

test("no destination address is registered: another stack owns the mailbox", () => {
  assert.deepEqual(ofType(built, ADDRESS), []);
});

test("mail to the support address, and to nothing else, is matched", () => {
  const rule = only(built, RULE).inputs;
  assert.equal(rule.zoneId, "zone");
  assert.equal(rule.enabled, true);
  assert.deepEqual(rule.matchers, [{ type: "literal", field: "to", value: "support@animichi.com" }]);
});

test("the rule hands the mail to the Worker named in config, and forwards nothing", () => {
  assert.deepEqual(only(built, RULE).inputs.actions, [{ type: "worker", values: ["configured-intake"] }]);
});

test("sending is enabled on the apex, with the activity-log preview off", () => {
  assert.deepEqual(only(built, SENDING).inputs, { zoneId: "zone", name: "animichi.com", previewEnabled: false });
});

test("the mail records are Cloudflare's alone", () => {
  // Enabling Email Routing and Email Sending writes and locks the MX, SPF, DKIM
  // and cf-bounce records. A second SPF record beside them fails both.
  const records = ofType(built, DNS).filter((record) => /^(MX|TXT)$/.test(String(record.inputs.type)));
  assert.deepEqual(records, []);
  assert.doesNotMatch(JSON.stringify(ofType(built, DNS)), /cf-bounce/);
});
