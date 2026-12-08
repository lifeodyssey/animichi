#!/usr/bin/env bash
# Shared fixture for check-agents-refs.sh's behavioral tests —
# `check-agents-refs.test.sh` (which backtick spans are references and whether
# they resolve), `check-agents-refs-scope.test.sh` (which documents are read),
# `check-agents-refs-ignored.test.sh` (how a path .gitignore matches, or a
# generated output, is judged) and `check-agents-refs-package-root.test.sh` (a
# reference resolved against the package a document belongs to).
#
# Each case builds a throwaway git repository under one temp root and runs the
# script that sits beside this file from inside it: the script resolves its
# root through `git rev-parse --show-toplevel`. A mutation run copies this
# directory and edits the copy's script; the copied cases then run that one.
#
# Sourced, not run: the caller keeps `set -euo pipefail`, sources this file and
# runs its cases.
CHECK_SH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check-agents-refs.sh"
# This run's own directory: every fixture repo and output file lives under it,
# so two copies running at once never share a path, and nothing outlives the run.
TMPROOT="$(mktemp -d)"
trap 'rm -rf "${TMPROOT}"' EXIT

fail_test() {
  echo "FAIL: $1" >&2
  exit 1
}

# Writes $3 (printf's %b escapes) to path $2 of the fixture repo $1 and stages
# it forced, so a file the repo's .gitignore matches is tracked anyway, the way
# the real repository force-adds its `.claude/rules` files.
add_fixture_file() {
  mkdir -p "$(dirname "$1/$2")"
  printf '%b' "$3" > "$1/$2"
  git -C "$1" add -f -- "$2"
}

# A committed throwaway repo holding each <path> <content> pair given; prints
# its directory.
make_fixture_repo() {
  local repo
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  git -C "${repo}" init -q
  while [ "$#" -ge 2 ]; do
    add_fixture_file "${repo}" "$1" "$2"
    shift 2
  done
  git -C "${repo}" -c user.name=test -c user.email=test@example.com commit -q -m init
  echo "${repo}"
}

# Runs the script from inside the fixture repo ($1), writing combined output to
# $2, and prints the exit code for the caller to capture.
run_check() {
  local repo="$1" out="$2" rc=0
  (cd "${repo}" && bash "${CHECK_SH}") >"${out}" 2>&1 || rc=$?
  echo "${rc}"
}
