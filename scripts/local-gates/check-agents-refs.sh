#!/usr/bin/env bash
# Narrow, provable context-doc reference check (#745): every backtick path
# candidate in a context document must resolve against the repo root or the
# referencing file's directory. Replaces the agnix lint.
#
# The context documents are every tracked AGENTS.md, CLAUDE.md and README.md,
# and the path-scoped rules under .claude/rules/. Dated history is out of
# scope: docs/archive/ is read-only (DOCS_POLICY), and a directory under
# docs/iterations/ whose name carries its date (orca-2026-09-19,
# refactor-skeleton-2026-08) is a dated record, whose code paths name the tree
# as it stood then — correcting them would rewrite the record. An iteration
# directory without a date, and the pointer docs/iterations/README.md, are read.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
ROOT="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "${ROOT}")"
cd "${ROOT}"

TOTAL_FILES=0
TOTAL_REFS=0
TOTAL_BROKEN=0

list_context_docs() {
  git ls-files -- '*AGENTS.md' '*CLAUDE.md' '*README.md' '.claude/rules/*.md' \
    ':!docs/archive/' ':(exclude,glob)docs/iterations/*[0-9][0-9][0-9][0-9]-[0-9][0-9]*/**'
}

extract_candidates() {
  local file="$1"
  grep -on '`[^`]*`' "${file}" | sed 's/^\([0-9][0-9]*\):`\(.*\)`$/\1:\2/'
}

# Conservative candidate filter: no space/glob/angle/$/paren, no http prefix,
# plus five skip rules for the live-run false-positive classes:
#  (1) '@'-prefixed scoped npm packages (@animichi/contract);
#  (2) '/'-prefixed URL paths (repo refs are never written absolute);
#  (3) bare filenames — a '/' is required to judge a reference at all
#      (ci.yml is too ambiguous);
#  (4) a last path segment with no dot must resolve as a directory under
#      either base, else it is unprovable and skipped (npm subpaths like
#      drizzle-orm/pg-core, R2 prefixes like rollback-backups/);
#  (5) a value rather than a path: an assignment's '='
#      (TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock), or a ':'
#      still there once a line suffix is gone — an image tag or a scheme
#      (mcr.microsoft.com/playwright:v1.62.0-noble).
# names_no_path holds the character rules and rules 1, 2, 3 and 5;
# is_candidate adds rule 4.
names_no_path() {
  case "$1" in
    *' '*|*'*'*|*'{'*|*'<'*|*'$'*|*'('*|[Hh][Tt][Tt][Pp]*) return 0 ;;
    '@'*|'/'*|*'='*|*':'*) return 0 ;;
    */*) return 1 ;;
  esac
  return 0
}

is_candidate() {
  local c="$1" dir="$2" last
  names_no_path "$c" && return 1
  last="${c%/}"
  last="${last##*/}"
  case "$last" in
    *.*) return 0 ;;
    *) [ -d "${ROOT}/${c}" ] || [ -d "${dir}/${c}" ] ;;
  esac
}

resolves() {
  local base="$1" cand="${2%/}" real
  [ -e "${base}/${cand}" ] || return 1
  real="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "${base}/${cand}")"
  case "${real}" in
    "${ROOT}"|"${ROOT}"/*) return 0 ;;
  esac
  return 1
}

# What a tool writes into a working tree and a clean checkout never holds. CI's
# docs job runs on a bare checkout, so a reference to one cannot resolve there
# and is skipped by name. .gitignore is not asked: its Python-era `lib/` also
# matches TypeScript src/lib/ directories, and skipping whatever it matched hid
# every src/lib/… reference, one to a deleted file among them. Each entry is
# one a context document names:
#   node_modules/       pnpm's install tree
#   .output/            the web app's production build
#   coverage/           a package's coverage report
#   routeTree.gen.ts    TanStack Router's generated route tree
#   e2e/visual/report/  the visual pipeline's verdicts
is_generated_output() {
  case "/$1/" in
    */node_modules/*|*/.output/*|*/coverage/*|*/routeTree.gen.ts/|/e2e/visual/report/*) return 0 ;;
  esac
  return 1
}

# Judges one backtick span ($4) on line $3 of the context doc $1, which lives
# in directory $2. A `:line` suffix points into a file, so the file is what must
# resolve (infra/topology-staging.test.ts:41-44).
judge_candidate() {
  local file="$1" dir="$2" line="$3" cand="${4%%:[0-9]*}"
  is_candidate "${cand}" "${dir}" || return 0
  if is_generated_output "${cand}" || is_generated_output "${dir}/${cand}"; then return 0; fi
  TOTAL_REFS=$((TOTAL_REFS + 1))
  if resolves "${ROOT}" "${cand}" || resolves "${dir}" "${cand}"; then return 0; fi
  TOTAL_BROKEN=$((TOTAL_BROKEN + 1))
  echo "${file}:${line}: broken reference \`${cand}\`"
}

check_file() {
  local file="$1" dir line cand
  dir="$(dirname "${file}")"
  while IFS=: read -r line cand; do
    judge_candidate "${file}" "${dir}" "${line}" "${cand}"
  done < <(extract_candidates "${file}")
}

main() {
  local file
  while read -r file; do
    [ -f "${file}" ] || continue
    TOTAL_FILES=$((TOTAL_FILES + 1))
    check_file "${file}"
  done < <(list_context_docs)
  summarize
}

summarize() {
  if [ "${TOTAL_BROKEN}" -gt 0 ]; then
    exit 1
  fi
  echo "checked ${TOTAL_FILES} files, ${TOTAL_REFS} references, all resolve"
}

main
