#!/usr/bin/env bash
# #1198 park lifted by owner decision (docs/specs/2026-08-26-system-health-audit.md §6.3):
# staging deploys were verified only by exit code, never by an actual request. This checks
# the two surfaces a broken staging deploy breaks first — the agent healthz probe (via the
# edge worker) and the SSR shell — with retries for deploy propagation, and fails closed so
# a broken staging blocks promote-production instead of silently passing it on.
set -euo pipefail

BASE_URL="${1:?staging edge base URL required}"
# The web app lives on its own worker: the zone hostname routes `/` to it,
# but on workers.dev each worker only answers for itself — so the SSR-shell
# probe needs the web worker's own origin, not the edge's.
WEB_URL="${2:-$BASE_URL}"
ATTEMPTS="${SMOKE_ATTEMPTS:-3}"
RETRY_DELAY="${SMOKE_RETRY_DELAY:-10}"
# What a check returns, and what this script exits with, when Cloudflare challenged the probe instead
# of passing it on: the release was neither seen to work nor seen to be broken. Staging fails on it
# like on any other exit; production-smoke.sh tells it apart.
readonly CHALLENGED=3
# What the latest attempt to meet a challenge did check.
CHECKED=""

fail() { echo "::error title=staging smoke::$*"; exit 1; }

# The Cloudflare Access service token this probe presents (D3 #1369). CD opens
# the pair from the staging ESC environment and guards both names before this
# runs, so in CI it is always set. It stays optional here because the same
# script is what an operator points at a local `wrangler dev`, which is behind
# no Access application.
#
# Half a token IS a failure, and a loud one. Access answers a request carrying
# one of the two headers exactly as it answers one carrying neither — a 302 to
# the identity provider's login page — so the probe would read an HTML login
# page where it expected JSON and report a broken deploy. Naming the missing
# variable is the difference between that and one export.
ACCESS_HEADERS=()

# The host of a URL: no scheme, no credentials, no port, no path. Bracketed IPv6
# keeps its brackets, which is the form `URL.hostname` produces on the TS side.
url_host() {
  local rest="${1#*://}"
  rest="${rest##*@}"
  rest="${rest%%/*}"
  case "$rest" in
    \[*\]*) printf '%s]' "${rest%%\]*}" ;;
    *) printf '%s' "${rest%%:*}" ;;
  esac
}

# MIRROR of `isLoopbackHostname` in packages/contract/src/access-service-token.ts.
# A shell script cannot import that module, so the list is spelled twice; both
# spellings carry a test row per form, and `staging-smoke-check.test.sh` greps
# both files for the same literals so a rename cannot land in only one of them. `127.[0-9]*.[0-9]*.[0-9]*` also matches a
# hostname like `127.0.0.1.example.com`; that direction is the safe one — it
# refuses rather than sends.
is_loopback_url() {
  case "$(url_host "$1")" in
    localhost|*.localhost|'[::1]'|'[::]'|0.0.0.0) return 0 ;;
    127.[0-9]*.[0-9]*.[0-9]*) return 0 ;;
  esac
  return 1
}

# The same asymmetry the TS callers apply: a probe pointed at this machine is
# behind no Access application, so a token declared against one is refused by
# name rather than sent. Refused and not silently dropped, because a dropped
# credential is indistinguishable from a broken one at the far end.
refuse_token_against_loopback() {
  local url
  for url in "$BASE_URL" "$WEB_URL"; do
    if is_loopback_url "$url"; then
      fail "CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET are set while probing $url: staging's Access service token is never sent to a loopback origin"
    fi
  done
}

read_access_service_token() {
  local id="${CF_ACCESS_CLIENT_ID:-}" secret="${CF_ACCESS_CLIENT_SECRET:-}"
  if [ -n "$id" ] && [ -n "$secret" ]; then
    refuse_token_against_loopback
    ACCESS_HEADERS=(-H "CF-Access-Client-Id: $id" -H "CF-Access-Client-Secret: $secret")
    return
  fi
  if [ -n "$id" ]; then fail "CF_ACCESS_CLIENT_SECRET is unset while CF_ACCESS_CLIENT_ID is set: Cloudflare Access takes both headers or neither"; fi
  if [ -n "$secret" ]; then fail "CF_ACCESS_CLIENT_ID is unset while CF_ACCESS_CLIENT_SECRET is set: Cloudflare Access takes both headers or neither"; fi
}

# The body, then a last line of the status and `cf-mitigated`, the header Cloudflare sets to
# `challenge` on every challenge page and on nothing else
# (developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response).
http_exchange() {
  curl -sS --max-time 15 -w '\n%{http_code} %header{cf-mitigated}' ${ACCESS_HEADERS[@]+"${ACCESS_HEADERS[@]}"} "$1"
}

# Fetch $1 into the caller's `code` and `body`.
fetch() {
  local response status
  response="$(http_exchange "$1")" || return 1
  status="${response##*$'\n'}"
  body="${response%$'\n'*}"
  code="${status%% *}"
  [ "${status#* }" != challenge ] || { echo "$1 was answered by a Cloudflare challenge" >&2; return "$CHALLENGED"; }
}

healthz_ok() {
  local code body
  fetch "$BASE_URL/healthz" || return
  [ "$code" = "200" ] || { echo "healthz returned HTTP $code: $body" >&2; return 1; }
  jq -e '.status == "ok"' <<<"$body" >/dev/null 2>&1 || { echo "healthz body missing status=ok: $body" >&2; return 1; }
}

shell_ok() {
  local code body
  fetch "$WEB_URL/" || return
  [ "$code" = "200" ] || { echo "/ returned HTTP $code" >&2; return 1; }
  grep -q 'app-splash' <<<"$body" || { echo "/ body is missing the app-splash SSR marker" >&2; return 1; }
}

what_was_checked() { # what_was_checked <healthz's verdict> <the shell's verdict>
  if [ "$1" -eq 0 ]; then echo "only $BASE_URL/healthz was checked"; return; fi
  if [ "$2" -eq 0 ]; then echo "only $WEB_URL/ was checked"; return; fi
  echo "nothing was checked"
}

# Both surfaces every time: a challenge on one must not hide that the other is broken.
run_checks() {
  local healthz=0 shell=0
  healthz_ok || healthz=$?
  shell_ok || shell=$?
  if [ "$healthz" -eq 1 ] || [ "$shell" -eq 1 ]; then return 1; fi
  if [ $((healthz + shell)) -eq 0 ]; then return; fi
  CHECKED="$(what_was_checked "$healthz" "$shell")"
  return "$CHALLENGED"
}

# A surface seen broken and never seen to recover is broken, whatever a later challenge hid.
give_up() { # give_up <0 when every attempt met only challenges>
  [ "$1" -eq 0 ] || fail "staging smoke check failed after $ATTEMPTS attempts"
  # On stdout: production-smoke.sh repeats it.
  echo "Cloudflare challenged the smoke check on all $ATTEMPTS attempts, so it is incomplete: on the last one, $CHECKED."
  exit "$CHALLENGED"
}

main() {
  local attempt=1 verdict broken=0
  read_access_service_token
  while :; do
    verdict=0
    run_checks || verdict=$?
    [ "$verdict" -ne 0 ] || break
    [ "$verdict" -eq "$CHALLENGED" ] || broken=1
    [ "$attempt" -lt "$ATTEMPTS" ] || give_up "$broken"
    echo "staging smoke check attempt $attempt failed; retrying in ${RETRY_DELAY}s" >&2
    sleep "$RETRY_DELAY"
    attempt=$((attempt + 1))
  done
  echo "staging smoke check passed on attempt $attempt"
}

main
