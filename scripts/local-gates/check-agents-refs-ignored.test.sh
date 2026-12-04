#!/usr/bin/env bash
# SUT: scripts/local-gates/check-agents-refs.sh
# How check-agents-refs.sh judges a path that .gitignore matches: like any
# other. The root .gitignore's Python-era `lib/` also matches TypeScript
# `src/lib/` directories, so skipping whatever it matched hid every `src/lib/…`
# reference. Now a missing one fails, a present one resolves, and a file that is
# ignored but force-tracked, as the path-scoped rules are, resolves too. What a
# clean checkout never holds — build output, the install tree, coverage — is
# skipped by name instead. The throwaway repos come from
# check-agents-refs-fixture.sh.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/check-agents-refs-fixture.sh"

# ── A missing src/lib path fails although .gitignore matches `lib/` ─────────
test_ignored_lib_missing_reference_fails() {
  local repo out="${TMPROOT}/agents-ref-lib-missing.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/workers/catalog"
  printf 'lib/\n' > "${repo}/.gitignore"
  printf 'AGENTS.md\n`src/lib/route.ts`\n' > "${repo}/workers/catalog/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -ne 0 ] || fail_test "a missing src/lib path must fail although lib/ is ignored, got exit 0"
  grep -q 'workers/catalog/AGENTS.md:2: broken reference `src/lib/route.ts`' "${out}" || fail_test "output must name the file and candidate: $(cat "${out}")"
  echo "PASS: a missing src/lib path fails although lib/ is ignored"
}

# ── A present src/lib path, re-included past `lib/` as the repository's own
#    .gitignore does, is judged and resolves ─────────────────────────────────
test_ignored_lib_present_reference_resolves() {
  local repo out="${TMPROOT}/agents-ref-lib-present.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/workers/users/src/lib"
  printf 'lib/\n!workers/users/src/lib/\n!workers/users/src/lib/**\n' > "${repo}/.gitignore"
  printf 'export {}\n' > "${repo}/workers/users/src/lib/errors.ts"
  printf 'AGENTS.md\n`src/lib/errors.ts`\n' > "${repo}/workers/users/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "a present src/lib path should pass, got exit ${rc}: $(cat "${out}")"
  grep -q "1 references, all resolve" "${out}" || fail_test "the src/lib reference must be judged, not skipped: $(cat "${out}")"
  echo "PASS: a present src/lib path is judged and resolves"
}

# ── A force-tracked file under an ignored directory, named by a rule in the
#    same directory, is judged and resolves ──────────────────────────────────
test_ignored_tracked_reference_resolves() {
  local repo out="${TMPROOT}/agents-ref-tracked.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/.claude/rules"
  printf '.claude/\n' > "${repo}/.gitignore"
  printf 'rule\n' > "${repo}/.claude/rules/ci.md"
  printf 'rule\n`.claude/rules/ci.md`\n' > "${repo}/.claude/rules/tests.md"
  git -C "${repo}" init -q
  git -C "${repo}" add -f .claude/rules/ci.md .claude/rules/tests.md
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "an ignored but tracked path should pass, got exit ${rc}: $(cat "${out}")"
  grep -q "1 references, all resolve" "${out}" || fail_test "the tracked reference must be judged, not skipped: $(cat "${out}")"
  echo "PASS: an ignored but tracked path is judged and resolves"
}

# ── What a clean checkout never holds is skipped by name, under both bases
#    and with no .gitignore entry: the web build, its generated route tree,
#    the install tree, coverage and the visual pipeline's report ─────────────
test_generated_output_skipped() {
  local repo out="${TMPROOT}/agents-ref-generated.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/apps/web" "${repo}/e2e/visual"
  printf 'AGENTS.md\n`.output/server/index.mjs` `src/routeTree.gen.ts` `node_modules/pkg/index.js` `coverage/lcov.info`\n' > "${repo}/apps/web/AGENTS.md"
  printf 'README.md\n`report/summary.json` `e2e/visual/report/f.json`\n' > "${repo}/e2e/visual/README.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "generated output must be skipped, got exit ${rc}: $(cat "${out}")"
  grep -q "checked 2 files, 0 references" "${out}" || fail_test "generated output should not be counted: $(cat "${out}")"
  echo "PASS: generated output is skipped by name under both bases"
}

# ── A missing path that only resembles generated output still fails: a name
#    matches whole path segments, and the report only under e2e/visual/ ──────
test_generated_output_lookalike_fails() {
  local repo out="${TMPROOT}/agents-ref-lookalike.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/pkg"
  printf 'AGENTS.md\n`src/report/summary.json` `src/coverage-map.ts`\n' > "${repo}/pkg/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -ne 0 ] || fail_test "a missing lookalike of generated output must fail, got exit 0"
  grep -q 'pkg/AGENTS.md:2: broken reference `src/report/summary.json`' "${out}" || fail_test "a report outside e2e/visual must be judged: $(cat "${out}")"
  grep -q 'pkg/AGENTS.md:2: broken reference `src/coverage-map.ts`' "${out}" || fail_test "a name that only contains coverage must be judged: $(cat "${out}")"
  echo "PASS: a missing path that only resembles generated output fails"
}

test_ignored_lib_missing_reference_fails
test_ignored_lib_present_reference_resolves
test_ignored_tracked_reference_resolves
test_generated_output_skipped
test_generated_output_lookalike_fails

echo "All check-agents-refs.sh ignored-path tests passed."
