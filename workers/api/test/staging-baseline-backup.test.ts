// SUT: infra/database-access/reset-staging-baseline.backup.sh — the backup branch's lookup is
// three-way, never two. Bash disables errexit inside an `if` condition, so the old two-way
// `backup_exists` read a failed or unparseable `branches list` exactly as a confirmed absence
// and proceeded to create a backup and drop the schema on a guess. "Checked and confirmed
// absent" and "could not determine" must be distinct outcomes: every failure of the lookup
// itself — a non-zero exit, zero bytes, whitespace, a second document, a wrong shape, a
// malformed entry or a duplicate match — refuses the reset before anything is created or
// dropped. Command substitution strips trailing newlines and drops NUL bytes, so the lookup's
// outcome rides an explicit absent/present token a malformed answer can never downgrade.
import assert from "node:assert/strict";
import test from "node:test";

import { type Outcome, sourcedResetScript } from "./reset-staging-baseline-script.ts";

// `ensure_backup` with the shipped lookup, a neonctl stub answering the case's list outcome
// byte for byte, and the calls recorded on stderr (`ensure_backup` discards what neonctl prints
// on stdout): LIST once per lookup, CREATE once per creation. The instant the lookup confirmed
// is echoed back after it, so a reuse proves what it reused.
const ensureWithList = (listExit: number, listOut: string): Outcome => sourcedResetScript(`
PROJECT_ID=proj
BRANCH_ID=br
DROP_MARKER_SCHEMA=false
neonctl() {
  if [ "$1" = branches ] && [ "$2" = list ]; then
    echo "LIST" >&2
    printf '%s' '${listOut}'
    return ${String(listExit)}
  fi
  echo "CREATE $*" >&2
}
query_bool() { return 0; }
ensure_backup
echo "REACHED created_at=$BACKUP_CREATED_AT"`);

const REFUSAL = /refusing reset: cannot confirm whether staging-before-prisma-baseline exists/;

const assertFailsClosed = (outcome: Outcome): void => {
  assert.equal(outcome.status, 1);
  assert.doesNotMatch(outcome.stderr, /CREATE/);
  assert.doesNotMatch(outcome.stdout, /REACHED/);
  assert.match(outcome.stderr, REFUSAL);
};

void test("a branches list that exits non-zero refuses the reset and creates nothing", () => {
  const outcome = ensureWithList(3, "[]");
  assertFailsClosed(outcome);
  assert.match(outcome.stderr, /neonctl branches list exited 3/);
});

// Every answer that is not exactly one valid branch list fails closed. Shell metacharacters are
// single-quoted away in the stub above; the JSON escapes (\n, \u0000) are jq's to decode.
const UNCONFIRMABLE: readonly (readonly [string, string])[] = [
  ["zero bytes", ""],
  ["only whitespace", "  "],
  ["no JSON", "this is not json"],
  ["an object instead of an array", "{}"],
  ["a non-object entry", '[["staging-before-prisma-baseline"]]'],
  ["an entry with no name", "[{}]"],
  ["an entry with a null name", '[{"name":null}]'],
  ["an entry with a numeric name", '[{"name":7}]'],
  ["an entry with an empty name", '[{"name":""}]'],
  ["a matching entry with a null created_at", '[{"name":"staging-before-prisma-baseline","created_at":null}]'],
  ["a matching entry with an empty created_at", '[{"name":"staging-before-prisma-baseline","created_at":""}]'],
  ["a matching entry with a newline for created_at", '[{"name":"staging-before-prisma-baseline","created_at":"\\n"}]'],
  ["a matching entry whose created_at ends in a newline", '[{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T09:00:00Z\\n"}]'],
  ["a matching entry with a NUL escape in created_at", '[{"name":"staging-before-prisma-baseline","created_at":"\\u0000"}]'],
  ["a matching entry whose created_at omits time digits", '[{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T:Z"}]'],
  ["a matching entry with out-of-range calendar fields in created_at", '[{"name":"staging-before-prisma-baseline","created_at":"2026-99-99T99:99:99Z"}]'],
  ["a matching entry on February 29 of a non-leap year", '[{"name":"staging-before-prisma-baseline","created_at":"2026-02-29T00:00:00Z"}]'],
  ["a matching entry on April 31", '[{"name":"staging-before-prisma-baseline","created_at":"2026-04-31T12:00:00Z"}]'],
  ["a matching entry with an out-of-range timezone offset", '[{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T12:00:00+25:00"}]'],
  ["the backup named twice", '[{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T09:00:00Z"},{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T10:00:00Z"}]'],
  ["the backup named once validly and once with null created_at", '[{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T09:00:00Z"},{"name":"staging-before-prisma-baseline","created_at":null}]'],
];

for (const [shape, listOut] of UNCONFIRMABLE) {
  void test(`a branches list answering ${shape} refuses and creates nothing`, () => {
    assertFailsClosed(ensureWithList(0, listOut));
  });
}

// A multi-document answer, written into the stub as two lines: the single quotes above cannot
// carry a newline through the TS template, so this one case builds the payload in the shell.
void test("a second document behind a valid array refuses and creates nothing", () => {
  const outcome = sourcedResetScript(`
PROJECT_ID=proj
BRANCH_ID=br
DROP_MARKER_SCHEMA=false
neonctl() {
  if [ "$1" = branches ] && [ "$2" = list ]; then
    echo "LIST" >&2
    printf '[]\\n[]'
    return 0
  fi
  echo "CREATE $*" >&2
}
query_bool() { return 0; }
ensure_backup
echo "REACHED created_at=$BACKUP_CREATED_AT"`);
  assertFailsClosed(outcome);
});

void test("a confirmed-absent lookup creates the backup branch", () => {
  const outcome = ensureWithList(0, "[]");
  assert.equal(outcome.status, 0);
  assert.match(outcome.stderr, /\nCREATE branches create --project-id proj --parent br --name staging-before-prisma-baseline --no-compute --output json\n/);
});

void test("a lookup naming only other branches is confirmed absent and creates the backup", () => {
  const outcome = ensureWithList(0, '[{"name":"some-other-branch","created_at":"2026-09-18T09:00:00Z"}]');
  assert.equal(outcome.status, 0);
  assert.match(outcome.stderr, /CREATE branches create /);
});

// The reuse is no no-op: the lookup ran exactly once, the instant it confirmed is the one the
// backup is reused under, and no creation follows. Mutating `ensure_backup` to a no-op turns
// every one of these red.
const VALID_CREATED_AT: readonly (readonly [string, string])[] = [
  ["a UTC instant", "2026-09-18T09:00:00Z"],
  ["a leap-day instant with fractional seconds and a positive offset", "2024-02-29T23:59:59.123456+09:00"],
  ["an instant with a negative half-hour offset", "2026-09-18T09:00:00-05:30"],
];

for (const [label, createdAt] of VALID_CREATED_AT) {
  void test(`a confirmed-present backup with ${label} is reused under the instant the lookup read`, () => {
    const outcome = ensureWithList(0, `[{"name":"staging-before-prisma-baseline","created_at":"${createdAt}"}]`);
    assert.equal(outcome.status, 0);
    assert.equal(outcome.stderr.split("\n").filter((line) => line === "LIST").length, 1);
    assert.doesNotMatch(outcome.stderr, /CREATE/);
    assert.equal(outcome.stdout, `REACHED created_at=${createdAt}\n`);
  });
}
