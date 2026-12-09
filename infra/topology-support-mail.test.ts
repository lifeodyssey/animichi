/** Production's support address, forwarding: the last of its two applies.
 *
 * Separate files for the first apply (`topology-support-mail-unverified.test.ts`)
 * and for a stack with no zone (`topology-support-mail-without-zone.test.ts`),
 * because `index.ts` builds at import time and a process can load it once — see
 * `testing/harness.ts`. That staging declares none of it is in
 * `topology-staging.test.ts`, and that an unset mailbox is a no-op is in
 * `topology-prod.test.ts`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as pulumi from "@pulumi/pulumi";
import { buildStack, only, ofType, unseal, type Built } from "./testing/harness.ts";

const built: Built[] = await buildStack("prod", {
  cloudflareAccountId: "acct",
  cloudflareZoneId: "zone",
  supportMailbox: "private.mailbox@example.com",
  supportMailboxVerified: "true",
});

const MAIL_DNS = "cloudflare:index/emailRoutingDns:EmailRoutingDns";
const ADDRESS = "cloudflare:index/emailRoutingAddress:EmailRoutingAddress";
const RULE = "cloudflare:index/emailRoutingRule:EmailRoutingRule";
const DNS = "cloudflare:index/dnsRecord:DnsRecord";

test("Email Routing is enabled on the zone, and the zone is all it is told", () => {
  // Handed the apex as `name`, Cloudflare answers 422 "must be a subdomain"
  // (cloudflare/terraform-provider-cloudflare#5890): a root zone is the request
  // that names none.
  assert.deepEqual(only(built, MAIL_DNS).inputs, { zoneId: "zone" });
});

test("the mailbox is registered on the account, sealed", () => {
  const { accountId, email } = only(built, ADDRESS).inputs;
  assert.equal(accountId, "acct");
  assert.deepEqual(unseal(email), { isSecret: true, value: "private.mailbox@example.com" });
});

test("mail to the support address, and to nothing else, is forwarded", () => {
  const rule = only(built, RULE).inputs;
  assert.equal(rule.zoneId, "zone");
  assert.equal(rule.enabled, true);
  assert.deepEqual(rule.matchers, [{ type: "literal", field: "to", value: "support@animichi.com" }]);
});

test("the forward goes to the mailbox, sealed", () => {
  assert.deepEqual(unseal(only(built, RULE).inputs.actions), {
    isSecret: true,
    value: [{ type: "forward", values: ["private.mailbox@example.com"] }],
  });
});

test("the forward is sealed whole, not only the mailbox inside it", async () => {
  // Pulumi's engine seals an output only where the input of the same name is
  // itself a secret. The input the test above reads cannot tell the two apart:
  // the mock runtime lifts an inner secret to the top, and the engine does not.
  const { forwardTo } = await import("./src/support-mail.ts");
  assert.equal(await pulumi.isSecret(forwardTo(pulumi.secret("private.mailbox@example.com"))), true);
});

test("the mailbox is in no resource name and no unsealed input", () => {
  // A resource's name is printed in a public log by every preview and apply.
  const readable = built.map(({ name, inputs }) => [
    name,
    Object.values(inputs).filter((input) => !unseal(input).isSecret),
  ]);
  assert.doesNotMatch(JSON.stringify(readable), /private\.mailbox/);
});

test("the mail records are Cloudflare's alone", () => {
  // Enabling Email Routing writes the apex MX, SPF and DKIM records. A second
  // SPF record beside that one fails both.
  const records = ofType(built, DNS).filter((record) => /^(MX|TXT)$/.test(String(record.inputs.type)));
  assert.deepEqual(records, []);
});
