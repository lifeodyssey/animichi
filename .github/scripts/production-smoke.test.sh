#!/usr/bin/env bash
# SUT: .github/scripts/production-smoke.sh
# Which of three things a production smoke may say without failing the release: the surfaces
# answered, the domain is not open yet, or Cloudflare challenged the probe and left the check
# incomplete. Everything else fails, a refusal that only looks like a challenge included. A `curl`
# stub stands in for the network: each surface answers the words of its list in turn, the last one
# repeating.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/.github/scripts/production-smoke.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail=0

mkdir -p "$TMP/bin"
cat > "$TMP/bin/curl" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$STUB_DIR/argv"
surface=shell; answers="$STUB_SHELL"; healthy='<div class="app-splash"></div>'
case "${*: -1}" in */healthz) surface=healthz; answers="$STUB_HEALTHZ"; healthy='{"status":"ok"}' ;; esac
echo x >> "$STUB_DIR/$surface"
read -ra queue <<<"$answers"
turn=$(($(wc -l < "$STUB_DIR/$surface") - 1))
[ "$turn" -lt "${#queue[@]}" ] || turn=$((${#queue[@]} - 1))
case "${queue[$turn]}" in
  ok) printf '%s\n%s' "$healthy" '200 ' ;;
  challenge) printf '%s\n%s' 'Just a moment...' '403 challenge' ;;
  guardrails) printf '%s\n%s' 'refused' '403 guardrails' ;;
  unreachable) exit 7 ;;
  *) printf '%s\n%s' 'refused' "${queue[$turn]} " ;;
esac
STUB
chmod +x "$TMP/bin/curl"

open_stack="$TMP/open.yaml"
printf 'config:\n  seichijunrei-infra:webRoutesEnabled: "true"\n' > "$open_stack"
closed_stack="$TMP/closed.yaml"
printf 'config:\n  seichijunrei-infra:cloudflareAccountId: account\n' > "$closed_stack"
off_stack="$TMP/off.yaml"
printf 'config:\n  seichijunrei-infra:webRoutesEnabled: "false"\n' > "$off_stack"

check() { # check <label> <condition...>
  local label="$1"; shift
  if "$@"; then printf 'PASS %s\n' "$label"; else fail=$((fail + 1)); printf 'FAIL %s\n' "$label"; fi
}

same() { [ "$1" = "$2" ] || { printf 'want %s, got %s\n' "$1" "$2"; return 1; }; }

# smoke <stack file> <healthz answers> <shell answers>: leaves the exit code in RC, and the step's
# output, summary, log and probe count in RESULT, SUMMARY, LOG and PROBES.
smoke() {
  local dir; dir="$(mktemp -d "$TMP/run.XXXX")"
  : > "$dir/argv"; : > "$dir/output"; : > "$dir/summary"
  RC=0
  STUB_DIR="$dir" STUB_HEALTHZ="$2" STUB_SHELL="$3" PATH="$TMP/bin:$PATH" \
    GITHUB_OUTPUT="$dir/output" GITHUB_STEP_SUMMARY="$dir/summary" SMOKE_ATTEMPTS=3 SMOKE_RETRY_DELAY=0 \
    bash "$SCRIPT" https://apex.example.test "$1" > "$dir/log" 2>&1 || RC=$?
  RESULT="$(cat "$dir/output")"; SUMMARY="$(cat "$dir/summary")"; LOG="$(cat "$dir/log")"
  PROBES="$(wc -l < "$dir/argv" | tr -d ' ')"; ARGV="$(cat "$dir/argv")"
}

concludes() { # concludes <label> <result> <stack> <healthz> <shell>
  smoke "$3" "$4" "$5"
  check "$1: exits 0" same 0 "$RC"
  check "$1: records $2" same "result=$2" "$RESULT"
  check "$1: says so in the summary" test -n "$SUMMARY"
}

fails() { # fails <label> <stack> <healthz> <shell>
  smoke "$2" "$3" "$4"
  check "$1: fails" test "$RC" -ne 0
  check "$1: records no result" same "" "$RESULT"
}

concludes "both surfaces answer" passed "$open_stack" ok ok
check "a probe asks curl which answer is a challenge" grep -qF '%header{cf-mitigated}' <<<"$ARGV"

concludes "a topology that never mentions the domain" domain-closed "$closed_stack" ok ok
check "a closed domain is not probed" same 0 "$PROBES"
concludes "a topology that turns the domain off" domain-closed "$off_stack" unreachable unreachable
check "a domain turned off is not probed" same 0 "$PROBES"

# incomplete <label> <healthz> <shell> <what was checked>: the summary and the warning both say it.
incomplete() {
  concludes "$1" challenged "$open_stack" "$2" "$3"
  check "$1: the summary says what was checked" grep -qF "on the last one, $4." <<<"$SUMMARY"
  check "$1: the warning says what was checked" grep -qE "^::warning .*on the last one, $4\." <<<"$LOG"
}
incomplete "every probe is challenged" challenge challenge "nothing was checked"
incomplete "only healthz answers" ok challenge "only https://apex.example.test/healthz was checked"
incomplete "only the shell answers" challenge ok "only https://apex.example.test/ was checked"
incomplete "the surface that answers changes" "ok challenge" "challenge challenge ok" "only https://apex.example.test/ was checked"
concludes "a challenge that lifts" passed "$open_stack" "challenge ok" "challenge ok"
concludes "a failure that recovers" passed "$open_stack" "500 ok" "404 ok"

fails "a 403 that is not a challenge" "$open_stack" 403 403
fails "a 403 mitigated some other way" "$open_stack" guardrails guardrails
fails "a server error" "$open_stack" 500 ok
check "a failure keeps its error annotation" grep -q '^::error ' <<<"$LOG"
fails "a 503 that is not a challenge" "$open_stack" 503 503
fails "an unreachable origin" "$open_stack" unreachable unreachable
fails "a broken shell behind a challenged healthz" "$open_stack" challenge 500
fails "a broken healthz beside a challenged shell" "$open_stack" 500 challenge
fails "a failure that only a challenge follows" "$open_stack" "500 challenge" "ok"
fails "a stack file that is not there" "$TMP/absent.yaml" ok ok
printf 'config: [\n' > "$TMP/broken.yaml"
fails "a stack file that is not YAML" "$TMP/broken.yaml" ok ok

[ "$fail" -eq 0 ] || { echo "$fail production-smoke check(s) failed." >&2; exit 1; }
echo "All production-smoke tests passed."
