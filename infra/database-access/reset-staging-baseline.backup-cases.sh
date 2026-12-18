# shellcheck shell=bash
# The backup arm of reset-staging-baseline.test.sh: the lookup is three-way, and "could not
# determine" is never read as "confirmed absent" — a `branches list` that fails, or answers
# anything but exactly one valid branch list, refuses the reset before anything is created or
# dropped, where bash's errexit suppression inside the `if` condition used to send the run on to
# create a backup and drop the schema on a guess. Sourced by reset-staging-baseline.test.sh,
# which owns the harness, the container, the seeds these cases run on and the ledger assertion
# the repository contract licenses it to spell. BRANCH_LIST shapes what a successful lookup
# answers, byte for byte; BRANCH_LIST_EXIT is the lookup itself failing.

# The drop transactions are the only psql calls logged with -f; the reads never carry one.
schema_dropped() { grep -q -- " -f" "$CALL_LOG" && echo yes || echo no; }

# Every answer the lookup cannot confirm is the same refusal, by whichever name it fails:
# nothing created, nothing dropped, the seeds standing. The retired ledger's standing is asked
# through reset-staging-baseline.test.sh's own spelling of it.
fails_closed() {
  expect "and it refuses rather than guessing" yes "$(said "refusing reset: cannot confirm whether staging-before-prisma-baseline exists")"
  expect "and it takes no backup" no "$(backup_taken)"
  expect "and it drops nothing" no "$(schema_dropped)"
  expect "and the leftover table stands" bangumi "$(relation public.bangumi)"
  expect "and the retired ledger stands" yes "$(atlas_ledger_stands)"
}

# fails_closed_case <what the answer is> <BRANCH_LIST>: the cutover state, a successful lookup
# answering so, and the one refusal.
fails_closed_case() {
  new_case "the cutover state when branches list answers $1" "$ATLAS"
  BRANCH_LIST="$2" run_script 1
  fails_closed
}

# A lookup that fails outright: the run refuses, and nothing is created or dropped on the guess
# that no backup exists.
new_case "the cutover state when branches list fails" "$ATLAS"
BRANCH_LIST_EXIT=3 run_script 1
expect "and it says the backup's existence could not be confirmed" yes "$(said "cannot confirm whether staging-before-prisma-baseline exists")"
expect "and it says the lookup itself failed" yes "$(said "neonctl branches list exited 3")"
expect "and it takes no backup" no "$(backup_taken)"
expect "and it drops nothing" no "$(schema_dropped)"
expect "and the leftover table stands" bangumi "$(relation public.bangumi)"

# Zero bytes — the answer a truncated or empty response body leaves. Command substitution strips
# trailing newlines, so only the explicit absent/present token can carry the outcome; an empty
# answer must refuse, never read as absence.
fails_closed_case "zero bytes" ""
# Whitespace alone slurps to zero documents, as zero bytes does.
fails_closed_case "only whitespace" "  "
# A second document riding behind a valid one — exactly one document may answer.
fails_closed_case "a second array behind the first" '[]
[]'
fails_closed_case "an array behind an object" '{}
[]'
# A successful lookup whose answer is not JSON at all — a truncated or plain-text response.
fails_closed_case "no JSON" 'not json at all'
# Valid JSON of the wrong shape: an object where the array of branches belongs.
fails_closed_case "an object" '{}'
# Valid JSON whose array holds a non-object entry.
fails_closed_case "a non-object entry" '[["staging-before-prisma-baseline"]]'
# Every entry carries its name as a non-empty string, or the list is no branch list.
fails_closed_case "an entry with no name" '[{}]'
fails_closed_case "an entry with a null name" '[{"name":null}]'
fails_closed_case "an entry with a numeric name" '[{"name":7}]'
fails_closed_case "an entry with an empty name" '[{"name":""}]'
# A matching entry whose creation instant is missing, null, empty or carries what a shell
# string cannot hold or cannot keep: present can no more be confirmed than absent can.
fails_closed_case "a matching backup with a null created_at" '[{"name":"staging-before-prisma-baseline","created_at":null}]'
fails_closed_case "a matching backup with an empty created_at" '[{"name":"staging-before-prisma-baseline","created_at":""}]'
fails_closed_case "a matching backup with a newline for created_at" '[{"name":"staging-before-prisma-baseline","created_at":"\n"}]'
fails_closed_case "a matching backup whose created_at ends in a newline" '[{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T09:00:00Z\n"}]'
fails_closed_case "a matching backup with a NUL escape in created_at" '[{"name":"staging-before-prisma-baseline","created_at":"\u0000"}]'
# Malformed or calendar-invalid timestamps must also refuse on the no-marker cutover path
# (DROP_MARKER_SCHEMA=false), where backup_holds_marker never casts created_at in SQL.
fails_closed_case "a matching backup whose created_at omits time digits" '[{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T:Z"}]'
fails_closed_case "a matching backup with an impossible calendar date in created_at" '[{"name":"staging-before-prisma-baseline","created_at":"2026-99-99T99:99:99Z"}]'
# The backup's name exactly once: a second matching entry is no reuse, whichever answer came first.
fails_closed_case "the backup named twice" '[{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T09:00:00Z"},{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T10:00:00Z"}]'
fails_closed_case "the backup named once validly and once with a null created_at" '[{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T09:00:00Z"},{"name":"staging-before-prisma-baseline","created_at":null}]'

# A matching entry with a valid creation instant: the backup is reused, never recreated, and the
# reset proceeds — the pre-fix behaviour for a backup confirmed present.
new_case "the cutover state with the backup branch already taken" "$ATLAS"
BRANCH_LIST='[{"name":"staging-before-prisma-baseline","created_at":"2026-09-18T09:00:00Z"}]' run_script 0
expect "and it takes no new backup" no "$(backup_taken)"
expect "and the reset runs under the reused backup" yes "$(schema_dropped)"
expect "and the leftover table is gone" absent "$(relation public.bangumi)"

# A successful lookup naming only other branches — confirmed absent — creates the backup and
# proceeds, the pre-fix behaviour for a lookup that confirmed no backup.
new_case "the cutover state with only other branches present" "$ATLAS"
BRANCH_LIST='[{"name":"some-other-branch","created_at":"2026-09-18T09:00:00Z"}]' run_script 0
expect "and it takes the backup branch" yes "$(backup_taken)"
expect "and the leftover table is gone" absent "$(relation public.bangumi)"
