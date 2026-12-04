#!/usr/bin/env bash
# Shared fixture for check-agents-refs.sh's behavioral tests —
# `check-agents-refs.test.sh` (which backtick spans are references and whether
# they resolve), `check-agents-refs-scope.test.sh` (which documents are read)
# and `check-agents-refs-ignored.test.sh` (how a path .gitignore matches is
# judged).
#
# Each case builds a throwaway git repository under one temp root and runs the
# real script from inside it: the script resolves its root through
# `git rev-parse --show-toplevel`. CHECK_AGENTS_REFS_UNDER_TEST points the cases
# at a mutant copy instead.
#
# Sourced, not run: the caller keeps `set -euo pipefail`, sources this file and
# runs its cases.
CHECK_SH="${CHECK_AGENTS_REFS_UNDER_TEST:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check-agents-refs.sh}"
# This run's own directory: every fixture repo and output file lives under it,
# so two copies running at once never share a path, and nothing outlives the run.
TMPROOT="$(mktemp -d)"
trap 'rm -rf "${TMPROOT}"' EXIT

fail_test() {
  echo "FAIL: $1" >&2
  exit 1
}

# Commits the fixture repo ($1): everything its .gitignore admits, plus
# whatever the caller has already staged.
commit_fixture() {
  git -C "$1" init -q
  git -C "$1" add .
  git -C "$1" -c user.name=test -c user.email=test@example.com commit -q -m init
}

# Runs the script from inside the fixture repo ($1), writing combined output to
# $2, and prints the exit code for the caller to capture.
run_check() {
  local repo="$1" out="$2" rc=0
  (cd "${repo}" && bash "${CHECK_SH}") >"${out}" 2>&1 || rc=$?
  echo "${rc}"
}
