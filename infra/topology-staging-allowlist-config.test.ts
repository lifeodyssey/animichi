/** The staging allowlist as it is committed: readable by nobody.
 *
 * `topology-staging-allowlist.test.ts` pins what the program does with the list;
 * this is the file it comes from. The repository is public and the list is
 * private addresses, so each entry is ciphertext only Pulumi Cloud opens.
 *
 * Failures here run in public CI, on exactly the input that must not be printed.
 * So every assertion compares positions and counts, never the text it found.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";

const STACK_FILES = readdirSync(import.meta.dirname).filter((name) => /^Pulumi.*\.yaml$/.test(name));
const EMAIL_SHAPED = /[^\s@]+@[^\s@]+\.[^\s@]+/g;

function stackFile(name: string): string {
  return readFileSync(join(import.meta.dirname, name), "utf8");
}

/** The list exactly as committed, before Pulumi decrypts anything. */
function committedAllowlist(): unknown[] {
  const { config } = load(stackFile("Pulumi.staging.yaml")) as { config: Record<string, unknown> };
  return config["seichijunrei-infra:stagingAccessAllowedEmails"] as unknown[];
}

function isSealed(entry: unknown): boolean {
  return typeof entry === "object" && entry !== null && Object.keys(entry).join() === "secure";
}

test("every committed allowlist entry is ciphertext", () => {
  const entries = committedAllowlist();
  const readable = [...entries.keys()].filter((index) => !isSealed(entries[index]));
  assert.notEqual(entries.length, 0);
  assert.deepEqual(readable, [], "positions committed in the clear");
});

test("the stack files that are scanned include the one holding the allowlist", () => {
  // The anchor for the cases below: a filter that matched nothing would leave
  // them unwritten, and an unwritten case never fails.
  assert.ok(STACK_FILES.includes("Pulumi.staging.yaml"));
});

for (const name of STACK_FILES) {
  test(`${name} carries no readable email address`, () => {
    const count = stackFile(name).match(EMAIL_SHAPED)?.length ?? 0;
    assert.equal(count, 0, "email-shaped strings in a public file");
  });
}
