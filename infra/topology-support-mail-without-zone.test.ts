/** Production's support mailbox configured before its zone is.
 *
 * Production has no `cloudflareZoneId` until its domain steps begin. Until then
 * the mailbox must declare nothing, and must not stop the program either: a build
 * that throws here blocks every other production release.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStack, ofType, type Built } from "./testing/harness.ts";

const built: Built[] = await buildStack("prod", {
  cloudflareAccountId: "acct",
  supportMailbox: "private.mailbox@example.com",
  supportMailboxVerified: "true",
});

test("a mailbox without a zone declares nothing beside the buckets", () => {
  assert.equal(built.length, ofType(built, "cloudflare:index/r2Bucket:R2Bucket").length);
  assert.notEqual(built.length, 0);
});
