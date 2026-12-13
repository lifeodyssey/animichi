#!/usr/bin/env bash
# Collect this job's nonempty JUnit reports from the repository root.
set -euo pipefail

fail() { echo "collect-junit-reports: $*" >&2; exit 1; }

outcome=${GATES_OUTCOME:-}
case "$outcome" in
  success | failure) ;;
  *) printf 'files=\n' >> "$GITHUB_OUTPUT"; exit 0 ;;
esac

files=''
add_report() {
  local path=$1
  [[ -f "$path" && -s "$path" ]] || return 1
  files="${files:+$files,}$path"
}

case "${1:-}" in
  --package)
    [[ $# == 2 ]] || fail 'expected one workspace package after --package'
    root=$(pwd -P)
    package_dir=$(pnpm ls --filter "$2" --depth -1 --json | jq -er '.[0].path | strings') ||
      fail "could not resolve workspace package: $2"
    [[ "$package_dir" == "$root/"* ]] || fail "$2: workspace package is outside the repository root"
    # Bash expands the glob in sorted order under the C locale.
    export LC_ALL=C
    for path in "${package_dir#"$root/"}"/junit-results/*.junit.xml; do
      add_report "$path" || continue
    done
    ;;
  --required)
    shift
    [[ $# -gt 0 ]] || fail 'expected at least one report path after --required'
    for path in "$@"; do
      add_report "$path" || [[ "$outcome" == failure ]] || fail "missing or empty report: $path"
    done
    ;;
  *) fail 'expected --package PACKAGE or --required PATH ...' ;;
esac

[[ -n "$files" || "$outcome" == failure ]] || fail 'package gates succeeded without a nonempty JUnit report'
printf 'files=%s\n' "$files" >> "$GITHUB_OUTPUT"
