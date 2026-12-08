/** Production's support address before the mailbox is verified: the first apply.
 *
 * Registering the mailbox sends its owner a verification mail, and a forward to
 * an unverified mailbox does not work. So the rule waits for a later apply, and
 * this one must leave it out: if it failed half-way, the domain steps sharing the
 * apply would fail with it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStack, type Built } from "./testing/harness.ts";

const built: Built[] = await buildStack("prod", {
  cloudflareAccountId: "acct",
  cloudflareZoneId: "zone",
  supportMailbox: "private.mailbox@example.com",
});

test("the mailbox is registered and the rule that forwards to it is not", () => {
  const mail = built.map((resource) => resource.type).filter((type) => type.includes("emailRouting"));
  assert.deepEqual(mail.sort(), [
    "cloudflare:index/emailRoutingAddress:EmailRoutingAddress",
    "cloudflare:index/emailRoutingDns:EmailRoutingDns",
  ]);
});
