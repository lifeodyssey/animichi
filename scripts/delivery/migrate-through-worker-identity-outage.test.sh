#!/usr/bin/env bash
# SUT: scripts/delivery/migrate-through-worker.sh
# What migrate-through-worker.sh does with the migrator's 503s and 403s. The migrator answers 503
# `identity_unavailable` when it could not fetch GitHub's signing keys, so it could not check who is
# calling; it answers that before anything is applied, so the script waits it out, within a cap. Any
# other 503 may come after the migration ran, so asking again could migrate twice: it is never
# retried, and neither is a 403, the migrator's verdict on the token. Which answers count as the
# outage is pinned in identity-outage.test.sh; the sibling suite, migrate-through-worker.test.sh,
# owns the rest of the script (the bundle handshake, stale bundles, the receipt).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT/scripts/delivery/migrate-through-worker.sh"
SEALED_REF="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
WORKSPACE=""

fail() { echo "FAIL: $*" >&2; exit 1; }

# `curl` answers /healthz with the sealed identity and /migrate with the next status of STUB_CODES (the
# last repeats). Every call is logged. The body goes with the status: 403 is a refusal, 200 a receipt,
# and any other status carries STUB_ERROR (the outage by default).
make_curl_stub() {
  cat > "$WORKSPACE/bin/curl" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
args="$*"
case "$args" in
  *"/healthz"*)
    echo healthz >> "${CALL_LOG:?}"
    printf '{"prismaTarget":"%s"}\n' "${SEALED_REF:?}"
    ;;
  *"/migrate"*)
    echo migrate >> "$CALL_LOG"
    n="$(grep -c '^migrate$' "$CALL_LOG")"
    code="$(awk -v i="$n" '{ print (i <= NF) ? $i : $NF }' <<< "${STUB_CODES:?}")"
    out="${args#*-o }"; out="${out%% *}"
    case "$code" in
      200) printf '{"success":true,"prisma":{"markerHash":"%s","migrationsApplied":0}}\n' "$SEALED_REF" > "$out" ;;
      403) printf '{"error":"forbidden"}\n' > "$out" ;;
      *) printf '{"error":"%s"}\n' "${STUB_ERROR:-identity_unavailable}" > "$out" ;;
    esac
    printf '%s' "$code"
    ;;
  *) echo "curl stub: an unexpected call: $args" >&2; exit 1 ;;
esac
STUB
  chmod +x "$WORKSPACE/bin/curl"
  printf '#!/usr/bin/env bash\nexit 0\n' > "$WORKSPACE/bin/sleep"
  chmod +x "$WORKSPACE/bin/sleep"
}

setup() {
  WORKSPACE="$(mktemp -d)"
  mkdir -p "$WORKSPACE/bin"
  make_curl_stub
  printf '{"storage":{"storageHash":"%s"}}\n' "$SEALED_REF" > "$WORKSPACE/contract.json"
  export PATH="$WORKSPACE/bin:$PATH" CALL_LOG="$WORKSPACE/calls" SEALED_REF
  export RUNNER_TEMP="$WORKSPACE" MIGRATOR_URL="https://127.0.0.1:1" MIGRATOR_OIDC_TOKEN="minted-token-canary"
  export BUNDLE_POLL_ATTEMPTS=3 BUNDLE_POLL_SECONDS=0
  unset STUB_ERROR
  : > "$CALL_LOG"
}

teardown() { rm -rf "$WORKSPACE"; }

run_script() { bash "$SCRIPT" production "$WORKSPACE/contract.json" 2>&1; }

migrate_calls() { grep -c '^migrate$' "$CALL_LOG" || true; }

case_applies_after_the_outage_clears() {
  setup
  STUB_CODES="503 503 200" run_script > "$WORKSPACE/out" || fail "an outage that ends within three tries must not fail the release"
  grep -q "identity_unavailable; retrying (2/3)" "$WORKSPACE/out" || fail "must say it is retrying: $(cat "$WORKSPACE/out")"
  grep -q "migrator applied $SEALED_REF" "$WORKSPACE/out" || fail "must report the applied identity"
  [ "$(migrate_calls)" = 3 ] || fail "wrong number of attempts: $(migrate_calls)"
  teardown
}

case_gives_up_after_three_attempts() {
  setup
  STUB_CODES="503" run_script > "$WORKSPACE/out" && fail "an endless outage must fail the release"
  grep -q "could not verify the caller's identity after 3 attempts" "$WORKSPACE/out" || fail "wrong message: $(cat "$WORKSPACE/out")"
  [ "$(migrate_calls)" = 3 ] || fail "must stop at three attempts: $(migrate_calls)"
  teardown
}

# A 403 is the migrator's verdict on the token: a second request would only repeat it.
case_never_retries_a_403() {
  setup
  STUB_CODES="403 200" run_script > "$WORKSPACE/out" && fail "a 403 must fail the release"
  grep -q "migrator returned HTTP 403" "$WORKSPACE/out" || fail "wrong message: $(cat "$WORKSPACE/out")"
  [ "$(migrate_calls)" = 1 ] || fail "a 403 must not be retried: $(migrate_calls)"
  teardown
}

# Another 503 can arrive after the migration ran; a second request would migrate again.
case_never_retries_another_503() {
  setup
  export STUB_ERROR="migrator database not configured"
  STUB_CODES="503 200" run_script > "$WORKSPACE/out" && fail "another 503 must fail the release"
  grep -q "migrator returned HTTP 503" "$WORKSPACE/out" || fail "wrong message: $(cat "$WORKSPACE/out")"
  [ "$(migrate_calls)" = 1 ] || fail "another 503 must not be retried: $(migrate_calls)"
  teardown
}

for test_case in \
  case_applies_after_the_outage_clears \
  case_gives_up_after_three_attempts \
  case_never_retries_a_403 \
  case_never_retries_another_503; do
  "$test_case"
done

echo "PASS: migrate-through-worker-identity-outage.sh"
