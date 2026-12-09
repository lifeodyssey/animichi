#!/usr/bin/env bash
# Sourced by the clients that call the migrator Worker (migrate-through-worker.sh,
# verify-catalog-schema.sh). schema-preflight.sh waits out every 503 on its own, longer, cadence.
#
# The migrator answers HTTP 503 `identity_unavailable` when it could not fetch GitHub's signing
# keys and so could not check who is calling. That is a transient outage, not a refusal: the
# identity gate answers it before anything is applied, so repeating the request cannot repeat a
# mutation. A 403 is the migrator's verdict on the token and is never retried here, and neither is
# any other 503, whose cause is not known to precede an apply.
IDENTITY_ATTEMPTS="${IDENTITY_UNAVAILABLE_ATTEMPTS:-3}"
IDENTITY_SLEEP="${IDENTITY_RETRY_SECONDS:-5}"

# $1 the HTTP status, $2 the file holding the response body.
identity_unavailable_response() {
  [ "$1" = 503 ] && jq -e '.error == "identity_unavailable"' "$2" > /dev/null
}

# Waits before attempt $1 + 1 and succeeds; fails when the $IDENTITY_ATTEMPTS cap is spent, so the
# caller reports the outage instead of waiting on it forever.
await_identity_retry() {
  local attempt="$1"
  [ "$attempt" -lt "$IDENTITY_ATTEMPTS" ] || return 1
  echo "migrator answered 503 identity_unavailable; retrying ($attempt/$IDENTITY_ATTEMPTS)" >&2
  sleep "$IDENTITY_SLEEP"
}
