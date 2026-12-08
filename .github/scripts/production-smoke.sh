#!/usr/bin/env bash
# Smoke a production release at its public origin, and say what that established: the step output
# `result`, which the production receipt records, and one line of the job summary.
#
#   passed         both surfaces answered.
#   domain-closed  the selected topology does not open the domain, so there is no public origin to
#                  probe. A first release is always this: opening the domain binds it to Workers,
#                  and the first release is what publishes them. Read from the topology this job
#                  applied, never from DNS, where an outage looks the same.
#   challenged     Cloudflare challenged every probe. The zone's Bot Fight Mode challenges GitHub's
#                  runners, so the probe never reached the release and learned nothing about it.
#
# Anything else fails the release, and no result is recorded.
#
# Usage: production-smoke.sh <origin> <the selected topology's Pulumi.prod.yaml>
set -euo pipefail

ORIGIN="${1:?public origin required}"
STACK_FILE="${2:?production stack file required}"
SMOKE="$(dirname "${BASH_SOURCE[0]}")/staging-smoke-check.sh"
# The exit code staging-smoke-check.sh gives a probe that only ever met a challenge.
readonly CHALLENGED=3

# The flag that opens the domain (infra/src/web-routes.ts). Absent means closed there, and here.
web_routes_enabled() {
  ruby -ryaml -e 'print YAML.safe_load_file(ARGV[0]).fetch("config")["seichijunrei-infra:webRoutesEnabled"]' "$STACK_FILE"
}

conclude() { # conclude <result> <what it means>
  echo "result=$1" >> "$GITHUB_OUTPUT"
  echo "Production smoke: **$1**. $2" >> "$GITHUB_STEP_SUMMARY"
  echo "production smoke: $1. $2"
}

probe() {
  local verdict=0
  bash "$SMOKE" "$ORIGIN" "$ORIGIN" || verdict=$?
  case "$verdict" in
    0) conclude passed "$ORIGIN answered." ;;
    "$CHALLENGED")
      echo "::warning title=production smoke::Cloudflare challenged every probe of $ORIGIN, so nothing was checked"
      conclude challenged "Cloudflare challenged every probe of $ORIGIN, so nothing was checked. Open it in a browser." ;;
    *) exit "$verdict" ;;
  esac
}

main() {
  local enabled
  # An assignment, not a condition: a stack file that cannot be read stops here instead of reading as closed.
  enabled="$(web_routes_enabled)"
  if [ "$enabled" = true ]; then probe; return; fi
  conclude domain-closed "The selected topology does not open $ORIGIN yet, so there was nothing public to check."
}

main
