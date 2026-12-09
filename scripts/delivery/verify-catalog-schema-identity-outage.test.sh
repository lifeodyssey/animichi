#!/usr/bin/env bash
# SUT: scripts/delivery/verify-catalog-schema.sh
# What verify-catalog-schema.sh does when the migrator answers 503 `identity_unavailable` (it could not
# fetch GitHub's signing keys, so it could not check who is calling): the catalog read is repeated, within
# a cap, because that answer says nothing about the catalog; a 403 is never repeated. Which answers count
# as that outage is pinned in identity-outage.test.sh. The sibling suite, verify-catalog-schema.test.sh,
# owns what the script says about the catalog itself.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT/scripts/delivery/verify-catalog-schema.sh"
export OK_BODY='{"status":"ok","tables":{"bangumi":true,"points":true,"ingest_jobs":true},"missing":[]}'
WORKSPACE=""

fail() { echo "FAIL: $*" >&2; exit 1; }

# `curl` answers /catalog-schema with the next status of STUB_CODES (the last repeats) and the body
# that status goes with; every call is logged.
make_curl_stub() {
  cat > "$WORKSPACE/bin/curl" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
echo catalog-schema >> "${CALL_LOG:?}"
n="$(wc -l < "$CALL_LOG")"
code="$(awk -v i="$n" '{ print (i <= NF) ? $i : $NF }' <<< "${STUB_CODES:?}")"
args="$*"; out="${args#*-o }"; out="${out%% *}"
case "$code" in
  200) printf '%s' "${OK_BODY:?}" > "$out" ;;
  403) printf '{"error":"forbidden"}' > "$out" ;;
  *) printf '{"error":"identity_unavailable"}' > "$out" ;;
esac
printf '%s' "$code"
STUB
  chmod +x "$WORKSPACE/bin/curl"
}

setup() {
  WORKSPACE="$(mktemp -d)"
  mkdir -p "$WORKSPACE/bin"
  make_curl_stub
  printf '#!/usr/bin/env bash\nexit 0\n' > "$WORKSPACE/bin/sleep"
  chmod +x "$WORKSPACE/bin/sleep"
  export PATH="$WORKSPACE/bin:$PATH" CALL_LOG="$WORKSPACE/calls" RUNNER_TEMP="$WORKSPACE"
  export MIGRATOR_URL="https://127.0.0.1:1" MIGRATOR_OIDC_TOKEN="minted-token-canary"
  : > "$CALL_LOG"
}

teardown() { rm -rf "$WORKSPACE"; }

run_script() { bash "$SCRIPT" production 2>&1; }

calls() { tr '\n' ' ' < "$CALL_LOG"; }

case_waits_out_an_identity_outage() {
  setup
  STUB_CODES="503 503 200" run_script > "$WORKSPACE/out" || fail "an outage that ends within three tries must not fail the release"
  grep -q "identity_unavailable; retrying (2/3)" "$WORKSPACE/out" || fail "must say it is retrying: $(cat "$WORKSPACE/out")"
  [ "$(calls)" = "catalog-schema catalog-schema catalog-schema " ] || fail "wrong calls: $(calls)"
  teardown
}

case_gives_up_after_three_identity_outages() {
  setup
  STUB_CODES="503" run_script > "$WORKSPACE/out" && fail "an endless outage must fail the release"
  grep -q "migrator answered HTTP 503" "$WORKSPACE/out" || fail "must name the status: $(cat "$WORKSPACE/out")"
  [ "$(calls)" = "catalog-schema catalog-schema catalog-schema " ] || fail "must stop at three attempts: $(calls)"
  teardown
}

# A 403 is the migrator's verdict on the token: asking again would only repeat it.
case_never_retries_a_403() {
  setup
  STUB_CODES="403 200" run_script > "$WORKSPACE/out" && fail "a 403 must fail the release"
  grep -q "migrator answered HTTP 403" "$WORKSPACE/out" || fail "must name the status: $(cat "$WORKSPACE/out")"
  [ "$(calls)" = "catalog-schema " ] || fail "a 403 must not be retried: $(calls)"
  teardown
}

for test_case in \
  case_waits_out_an_identity_outage \
  case_gives_up_after_three_identity_outages \
  case_never_retries_a_403; do
  "$test_case"
done

echo "PASS: verify-catalog-schema-identity-outage.sh"
