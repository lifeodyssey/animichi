#!/usr/bin/env bash
# Narrow, provable context-doc reference check (#745): every backtick path
# candidate in a context document must resolve against the repository root, the
# referencing file's directory, or — when the file lies in a package — that
# package's root. Replaces the agnix lint.
#
# The context documents are every tracked AGENTS.md, CLAUDE.md,
# .claude/rules/*.md, .agents/rules/*.md and .rulesync/rules/*.md, wherever it
# lives, and every tracked README.md except
# dated history (decided by the owner's stand-in on 2026-12-05): a README under
# docs/archive/, which DOCS_POLICY keeps as read-only history, or under a
# directory directly below docs/iterations/ whose name carries a YYYY-MM-shaped
# date, a point-in-time record whose code paths name the tree as it stood then;
# correcting them would rewrite the record. A README in an undated iteration
# directory, and the pointer docs/iterations/README.md, are read.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
ROOT="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "${ROOT}")"
cd "${ROOT}"

TOTAL_FILES=0
TOTAL_REFS=0
TOTAL_BROKEN=0

# The README exclusions, as git pathspecs. A dated iteration directory is one
# directly under docs/iterations/ whose name contains digits shaped YYYY-MM, as
# orca-2026-09-19 and refactor-skeleton-2026-08 do; iter6 and s0v2 carry none.
# The match is by shape alone: the month is not checked to lie in 01-12, and the
# digits need no boundary, so a longer run of digits around them matches as
# well. Only that directory's own name counts: a date anywhere else in a
# README's path, a dated subdirectory of an undated iteration among them, does
# not leave the README out.
readonly README_ARCHIVE_EXCLUDED=':(exclude)docs/archive/'
readonly README_DATED_ITERATION_EXCLUDED=':(exclude,glob)docs/iterations/*[0-9][0-9][0-9][0-9]-[0-9][0-9]*/**'

list_context_docs() {
  git ls-files -- '*AGENTS.md' '*CLAUDE.md' '.claude/rules/*.md' '.agents/rules/*.md' '.rulesync/rules/*.md'
  git ls-files -- '*README.md' "${README_ARCHIVE_EXCLUDED}" "${README_DATED_ITERATION_EXCLUDED}"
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
#  (4) a last path segment with no dot must resolve as a directory under the
#      repository root or the referencing file's directory, or — when the file
#      lies in a package — under its package root, where even a missing interior
#      segment counts once the first segment is a directory of ours; else it is
#      unprovable and skipped (npm subpaths like drizzle-orm/pg-core, R2
#      prefixes like rollback-backups/, whose first segment is no directory of
#      ours);
#  (5) a value rather than a path: an assignment's '='
#      (TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock), or a ':'
#      still there once a line suffix is gone — an image tag or a scheme
#      (mcr.microsoft.com/playwright:v1.62.0-noble).
# names_no_path holds the character rules and rules 1, 2, 3 and 5; is_candidate
# adds rule 4 through extensionless_dir_candidate, against the package base
# package_root_of finds.
names_no_path() {
  case "$1" in
    *' '*|*'*'*|*'{'*|*'<'*|*'$'*|*'('*|[Hh][Tt][Tt][Pp]*) return 0 ;;
    '@'*|'/'*|*'='*|*':'*) return 0 ;;
    */*) return 1 ;;
  esac
  return 0
}

# Rule 4 for an extensionless candidate ($1, trailing slash already gone): it
# resolves as a directory under the repository root or the document's directory
# ($2) — the original two bases — or it lies in the document's package ($3, non-
# empty), where either the path itself is a directory or its first segment is.
# Grounding on a real first segment is what lets a missing interior segment read
# as a broken reference rather than an unprovable npm subpath (drizzle-orm/pg-core)
# or R2 prefix (rollback-backups/), whose first segment is no directory of ours.
# Leading './' and '/' are not segments: the candidate is advanced past any run
# of them to its first real segment, so './src/adapters/gone/' and its malformed
# './/' and '././' doubles all ground on src/ and read broken, while './control',
# grounding on 'control' — no directory of ours — stays unprovable like a bare
# subpath. A '..' is a real segment and still grounds on the parent. A single-
# segment candidate (first == whole) is left to the path-is-a-directory check
# above, which alone reads a directory like src/; grounding on its lone first
# segment would only repeat that check.
extensionless_dir_candidate() {
  local c="$1" dir="$2" pkg="$3" first="$1"
  if [ -d "${ROOT}/${c}" ] || [ -d "${dir}/${c}" ]; then return 0; fi
  [ -n "${pkg}" ] || return 1
  if [ -d "${pkg}/${c}" ]; then return 0; fi
  while :; do case "${first}" in ./*) first="${first#./}" ;; /*) first="${first#/}" ;; *) break ;; esac; done
  first="${first%%/*}"
  [ "${first}" != "${c}" ] && [ -d "${pkg}/${first}" ]
}

is_candidate() {
  local c="$1" dir="$2" pkg="$3" last
  names_no_path "$c" && return 1
  last="${c%/}"
  last="${last##*/}"
  case "$last" in
    *.*) return 0 ;;
    *) extensionless_dir_candidate "${c%/}" "${dir}" "${pkg}" ;;
  esac
}

# The path so far ($1, each segment led by '/') with its last segment
# cancelled, or with '/..' added when nothing is left to cancel: it then climbs
# above its start, which from either base lies outside the repository.
parent_of() {
  case "$1" in
    ''|*/..) printf '%s\n' "$1/.." ;;
    *) printf '%s\n' "${1%/*}" ;;
  esac
}

# The lexical form of path $1, relative to the repository root as $1 is: empty
# and '.' segments dropped, each '..' cancelling the segment before it, so
# './x', 'a/../x' and 'x' are one path.
normalized() {
  local out="" seg parts
  IFS=/ read -r -a parts <<< "$1"
  for seg in "${parts[@]}"; do
    case "${seg}" in
      ''|.) ;;
      ..) out="$(parent_of "${out}")" ;;
      *) out="${out}/${seg}" ;;
    esac
  done
  printf '%s\n' "${out#/}"
}

# A reference written with a trailing slash asserts a directory, not just any
# node — a README naming src/adapters/outbound/ means the directory, so a plain
# file at that path does not satisfy it.
names_a_directory() {
  case "$1" in */) return 0 ;; *) return 1 ;; esac
}

resolves() {
  local base="$1" cand="${2%/}" real
  if names_a_directory "$2"; then
    [ -d "${base}/${cand}" ] || return 1
  else
    [ -e "${base}/${cand}" ] || return 1
  fi
  real="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "${base}/${cand}")"
  case "${real}" in "${ROOT}"|"${ROOT}"/*) return 0 ;; esac
  return 1
}

# What a tool writes into a working tree and a clean checkout never holds. CI's
# docs job runs on a bare checkout, so a reference to one cannot resolve there
# and is skipped. Each is a real location, matched on the normalized path from
# the repository root and never as a segment name found anywhere; .gitignore is
# not asked either, since its Python-era `lib/` also matches TypeScript src/lib/
# directories and skipping whatever it matched hid every src/lib/… reference:
#   <package>/node_modules/        pnpm's install tree, in every directory that
#                                  holds a package.json, the root among them
#   <package>/coverage/            a coverage report, in the seven packages
#                                  whose tests write one (in_coverage_report)
#   apps/web/.output/              the web app's production build
#   apps/web/src/routeTree.gen.ts  TanStack Router's generated route tree
#   e2e/visual/report/             the visual pipeline's verdicts
is_generated_output() {
  case "$1" in
    ..|../*) return 1 ;;
    apps/web/.output|apps/web/.output/*|apps/web/src/routeTree.gen.ts) return 0 ;;
    e2e/visual/report|e2e/visual/report/*) return 0 ;;
  esac
  in_coverage_report "$1" || in_install_tree "$1"
}

# Whether path $1 lies in a package's coverage report: these seven packages run
# their tests with coverage on, and each lists coverage/ in its own .gitignore.
in_coverage_report() {
  case "$1" in
    apps/web/coverage|apps/web/coverage/*) return 0 ;;
    packages/agent/coverage|packages/agent/coverage/*) return 0 ;;
    packages/pi-session-neon/coverage|packages/pi-session-neon/coverage/*) return 0 ;;
    packages/prisma-geography/coverage|packages/prisma-geography/coverage/*) return 0 ;;
    workers/catalog/coverage|workers/catalog/coverage/*) return 0 ;;
    workers/migrator/coverage|workers/migrator/coverage/*) return 0 ;;
    workers/users/coverage|workers/users/coverage/*) return 0 ;;
  esac
  return 1
}

# Whether path $1 lies in the node_modules/ directly under a package root.
in_install_tree() {
  local wrapped="/$1/"
  case "${wrapped}" in
    */node_modules/*) [ -f "${ROOT}${wrapped%%/node_modules/*}/package.json" ] ;;
    *) return 1 ;;
  esac
}

# Whether candidate $1 names generated output, judged on its normalized path
# from the repository root, the document's directory ($2) and — when the
# document lies in a package — that package's root ($3).
names_generated_output() {
  local cand="$1" dir="$2" pkg="$3"
  if is_generated_output "$(normalized "${cand}")"; then return 0; fi
  if is_generated_output "$(normalized "${dir}/${cand}")"; then return 0; fi
  [ -n "${pkg}" ] && is_generated_output "$(normalized "${pkg}/${cand}")"
}

# Whether candidate $1 resolves to a path inside the repository, against the
# repository root, the document's directory ($2) or — when the document lies in
# a package — that package's root ($3).
resolves_for_doc() {
  local cand="$1" dir="$2" pkg="$3"
  if resolves "${ROOT}" "${cand}" || resolves "${dir}" "${cand}"; then return 0; fi
  [ -n "${pkg}" ] && resolves "${pkg}" "${cand}"
}

# Judges one backtick span ($5) on line $4 of the context doc $1, which lives in
# directory $2 of package $3 (empty outside any package). A `:line` suffix points
# into a file, so the file is what must resolve
# (infra/topology-staging.test.ts:41-44). Whether it is generated output is
# decided on its normalized form from each base; resolution reads the path as
# written, on the file system.
judge_candidate() {
  local file="$1" dir="$2" pkg="$3" line="$4" cand="${5%%:[0-9]*}"
  is_candidate "${cand}" "${dir}" "${pkg}" || return 0
  if names_generated_output "${cand}" "${dir}" "${pkg}"; then return 0; fi
  TOTAL_REFS=$((TOTAL_REFS + 1))
  if resolves_for_doc "${cand}" "${dir}" "${pkg}"; then return 0; fi
  TOTAL_BROKEN=$((TOTAL_BROKEN + 1))
  echo "${file}:${line}: broken reference \`${cand}\`"
}

# The package a document in directory $1 (repository-relative) belongs to: the
# nearest directory at or above it, below the repository root, that holds a
# package.json, printed repository-relative; empty when there is none — the
# repository root's own package.json does not make the root a package. A
# reference a README writes relative to this root
# (workers/catalog/src/application/README.md naming src/adapters/outbound/)
# resolves against it, a third base beside the root and the file's directory.
package_root_of() {
  local d="$1"
  while [ "${d}" != "." ] && [ "${d}" != "/" ]; do
    [ -f "${ROOT}/${d}/package.json" ] && { printf '%s\n' "${d}"; return 0; }
    d="$(dirname "${d}")"
  done
  return 0
}

check_file() {
  local file="$1" dir pkg line cand
  case "$file" in
    *AGENTS.md|*CLAUDE.md|.rulesync/rules/*|.claude/rules/*|.agents/rules/*)
      if grep -Eq '(/Users/[^/[:space:]]+|~/\.[[:alnum:]-]+/projects/|--session[-]dir|PI_CODING_AGENT_DIR)' "$file"; then
        printf 'Machine-specific context in %s\n' "$file" >&2
        TOTAL_BROKEN=$((TOTAL_BROKEN + 1))
      fi ;;
  esac
  dir="$(dirname "${file}")"
  pkg="$(package_root_of "${dir}")"
  while IFS=: read -r line cand; do
    judge_candidate "${file}" "${dir}" "${pkg}" "${line}" "${cand}"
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
