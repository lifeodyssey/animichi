#!/usr/bin/env bash
# SUT: scripts/delivery/identity-outage.sh
# Behaviour tests for the rule the migrator clients share when the migrator answers that it could
# not check who is calling (HTTP 503 `identity_unavailable`): which answer is that outage, and how
# many times a client waits it out. Each case sources the shipped script in its own shell and calls
# its functions; the clients' own suites prove they use it.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT/scripts/delivery/identity-outage.sh"
WORKSPACE=""

fail() { echo "FAIL: $*" >&2; exit 1; }

setup() {
  WORKSPACE="$(mktemp -d)"
  mkdir -p "$WORKSPACE/bin"
  # A recording stand-in for `sleep`: the cases assert what was asked for, not the wall clock.
  printf '#!/usr/bin/env bash\necho "$*" >> "%s/sleeps"\n' "$WORKSPACE" > "$WORKSPACE/bin/sleep"
  chmod +x "$WORKSPACE/bin/sleep"
  export PATH="$WORKSPACE/bin:$PATH"
  unset IDENTITY_UNAVAILABLE_ATTEMPTS IDENTITY_RETRY_SECONDS
}

teardown() { rm -rf "$WORKSPACE"; }

# Runs one function of the shipped script, as a client would after sourcing it.
rule() { bash -c 'source "$1"; shift; "$@"' _ "$SCRIPT" "$@"; }

answer() { printf '%s' "$1" > "$WORKSPACE/body.json"; }

is_outage() { rule identity_unavailable_response "$1" "$WORKSPACE/body.json" 2> /dev/null; }

case_only_a_503_naming_the_outage_is_the_outage() {
  setup
  answer '{"error":"identity_unavailable","message":"Retry shortly."}'
  is_outage 503 || fail "a 503 naming the outage must be recognised"
  is_outage 403 && fail "a 403 is a verdict on the token, never the outage"
  is_outage 200 && fail "a 200 is not the outage"
  answer '{"error":"schema_probe_unavailable"}'
  is_outage 503 && fail "another 503 is not known to precede an apply"
  answer 'not json'
  is_outage 503 && fail "an unreadable 503 is not the outage"
  rule identity_unavailable_response 503 "$WORKSPACE/missing.json" 2> /dev/null && fail "a missing body is not the outage"
  teardown
}

case_waits_and_retries_until_three_attempts_are_spent() {
  setup
  rule await_identity_retry 1 2> "$WORKSPACE/err" || fail "the first attempt must be retried"
  rule await_identity_retry 2 2>> "$WORKSPACE/err" || fail "the second attempt must be retried"
  rule await_identity_retry 3 2>> "$WORKSPACE/err" && fail "the third attempt must be the last"
  grep -q "identity_unavailable; retrying (1/3)" "$WORKSPACE/err" || fail "must say why it waits: $(cat "$WORKSPACE/err")"
  [ "$(cat "$WORKSPACE/sleeps")" = "$(printf '5\n5')" ] || fail "must pause 5 seconds before each retry: $(cat "$WORKSPACE/sleeps")"
  teardown
}

case_the_cap_and_the_pause_can_be_set_by_the_caller() {
  setup
  IDENTITY_UNAVAILABLE_ATTEMPTS=2 IDENTITY_RETRY_SECONDS=0 rule await_identity_retry 1 2> /dev/null || fail "attempt 1 of 2 must be retried"
  IDENTITY_UNAVAILABLE_ATTEMPTS=2 IDENTITY_RETRY_SECONDS=0 rule await_identity_retry 2 2> /dev/null && fail "attempt 2 of 2 must be the last"
  [ "$(cat "$WORKSPACE/sleeps")" = "0" ] || fail "must pause as asked: $(cat "$WORKSPACE/sleeps")"
  teardown
}

for test_case in \
  case_only_a_503_naming_the_outage_is_the_outage \
  case_waits_and_retries_until_three_attempts_are_spent \
  case_the_cap_and_the_pause_can_be_set_by_the_caller; do
  "$test_case"
done

echo "PASS: identity-outage.sh"
