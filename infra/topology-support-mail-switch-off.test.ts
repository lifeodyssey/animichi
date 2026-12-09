/** Production's support address before the intake Worker is confirmed: the switch is off.
 *
 * A route to a Worker that is not deployed, or whose mailbox is not verified,
 * bounces or drops the support address's mail. So the rule waits for the owner to
 * turn `supportMailRoutingEnabled` on, and this stack must leave it out. It also
 * proves that no private mailbox address is needed anywhere in the config.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStack, type Built } from "./testing/harness.ts";

const built: Built[] = await buildStack("prod", {
  cloudflareAccountId: "acct",
  cloudflareZoneId: "zone",
  supportMailWorker: "configured-intake",
});

test("Email Routing and sending are enabled, and no rule or address exists", () => {
  const mail = built
    .map((resource) => resource.type)
    .filter((type) => type.includes("emailRouting") || type.includes("emailSending"));
  assert.deepEqual(mail.sort(), [
    "cloudflare:index/emailRoutingDns:EmailRoutingDns",
    "cloudflare:index/emailSendingSubdomain:EmailSendingSubdomain",
  ]);
});
