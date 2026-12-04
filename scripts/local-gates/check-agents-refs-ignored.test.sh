#!/usr/bin/env bash
# SUT: scripts/local-gates/check-agents-refs.sh
# How check-agents-refs.sh judges a path that .gitignore matches: like any
# other. The root .gitignore's Python-era `lib/` also matches TypeScript
# `src/lib/` directories, so skipping whatever it matched hid every `src/lib/…`
# reference. Now a missing one fails, a present one resolves, and a file that is
# ignored but force-tracked, as the path-scoped rules are, resolves too. What a
# clean checkout never holds is skipped instead, and only at its real location
# on the normalized path: a package's install tree, the coverage report of a
# package whose tests write one, the web build and its route tree, the visual
# pipeline's report. The throwaway repos come from check-agents-refs-fixture.sh.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/check-agents-refs-fixture.sh"

# ── A missing src/lib path fails although .gitignore matches `lib/` ─────────
test_ignored_lib_missing_reference_fails() {
  local repo out="${TMPROOT}/agents-ref-lib-missing.out" rc
  repo="$(make_fixture_repo .gitignore 'lib/\n' workers/catalog/AGENTS.md 'AGENTS.md\n`src/lib/route.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a missing src/lib path must fail although lib/ is ignored, got exit 0"
  grep -q 'workers/catalog/AGENTS.md:2: broken reference `src/lib/route.ts`' "${out}" || fail_test "output must name the file and candidate: $(cat "${out}")"
  echo "PASS: a missing src/lib path fails although lib/ is ignored"
}

# ── A present src/lib path, re-included past `lib/` as the repository's own
#    .gitignore does, is judged and resolves ─────────────────────────────────
test_ignored_lib_present_reference_resolves() {
  local repo out="${TMPROOT}/agents-ref-lib-present.out" rc
  repo="$(make_fixture_repo .gitignore 'lib/\n!workers/users/src/lib/\n!workers/users/src/lib/**\n' workers/users/src/lib/errors.ts 'export {}\n' workers/users/AGENTS.md 'AGENTS.md\n`src/lib/errors.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "a present src/lib path should pass, got exit ${rc}: $(cat "${out}")"
  grep -q "1 references, all resolve" "${out}" || fail_test "the src/lib reference must be judged, not skipped: $(cat "${out}")"
  echo "PASS: a present src/lib path is judged and resolves"
}

# ── A force-tracked file under an ignored directory, named by a rule in the
#    same directory, is judged and resolves ──────────────────────────────────
test_ignored_tracked_reference_resolves() {
  local repo out="${TMPROOT}/agents-ref-tracked.out" rc
  repo="$(make_fixture_repo .gitignore '.claude/\n' .claude/rules/ci.md 'rule\n' .claude/rules/tests.md 'rule\n`.claude/rules/ci.md`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "an ignored but tracked path should pass, got exit ${rc}: $(cat "${out}")"
  grep -q "1 references, all resolve" "${out}" || fail_test "the tracked reference must be judged, not skipped: $(cat "${out}")"
  echo "PASS: an ignored but tracked path is judged and resolves"
}

# ── What a clean checkout never holds is skipped, under both bases and with
#    no .gitignore entry: the web build, its generated route tree, a package's
#    install tree and coverage, and the visual pipeline's report ─────────────
test_generated_output_skipped() {
  local repo out="${TMPROOT}/agents-ref-generated.out" rc
  repo="$(make_fixture_repo apps/web/package.json '{}\n' apps/web/AGENTS.md 'AGENTS.md\n`.output/server/index.mjs` `src/routeTree.gen.ts` `node_modules/pkg/index.js` `coverage/lcov.info`\n' e2e/visual/README.md 'README.md\n`report/summary.json` `e2e/visual/report/f.json`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "generated output must be skipped, got exit ${rc}: $(cat "${out}")"
  grep -q "checked 2 files, 0 references" "${out}" || fail_test "generated output should not be counted: $(cat "${out}")"
  echo "PASS: generated output is skipped under both bases"
}

# ── A missing path that only resembles generated output still fails: a name
#    matches whole path segments, the report only under e2e/visual/, and an
#    install tree only directly under a package root ──────────────────────────
test_generated_output_lookalike_fails() {
  local repo out="${TMPROOT}/agents-ref-lookalike.out" rc
  repo="$(make_fixture_repo pkg/AGENTS.md 'AGENTS.md\n`src/report/summary.json` `src/coverage-map.ts` `src/node_modules/dep/index.js`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a missing lookalike of generated output must fail, got exit 0"
  grep -q 'pkg/AGENTS.md:2: broken reference `src/report/summary.json`' "${out}" || fail_test "a report outside e2e/visual must be judged: $(cat "${out}")"
  grep -q 'pkg/AGENTS.md:2: broken reference `src/coverage-map.ts`' "${out}" || fail_test "a name that only contains coverage must be judged: $(cat "${out}")"
  grep -q 'pkg/AGENTS.md:2: broken reference `src/node_modules/dep/index.js`' "${out}" || fail_test "a node_modules outside a package root must be judged: $(cat "${out}")"
  echo "PASS: a missing path that only resembles generated output fails"
}

# ── A directory merely named coverage holds no generated output, under a
#    package root whose tests write no report as much as under a source tree:
#    only the coverage/ of a package whose tests write one does ──────────────
test_coverage_named_source_dir_fails() {
  local repo out="${TMPROOT}/agents-ref-coverage-dir.out" rc
  repo="$(make_fixture_repo package.json '{}\n' README.md 'README.md\n`src/lib/coverage/missing.ts`\n' AGENTS.md 'AGENTS.md\n`src/coverage/check.ts` `coverage/check.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a missing file under a coverage directory no test writes must fail, got exit 0"
  grep -q '^README.md:2: broken reference `src/lib/coverage/missing.ts`' "${out}" || fail_test "the README's path must be judged: $(cat "${out}")"
  grep -q '^AGENTS.md:2: broken reference `src/coverage/check.ts`' "${out}" || fail_test "the source coverage path must be judged: $(cat "${out}")"
  grep -q '^AGENTS.md:2: broken reference `coverage/check.ts`' "${out}" || fail_test "the root coverage path must be judged: $(cat "${out}")"
  echo "PASS: a directory named coverage that no test writes is judged like any other"
}

# ── Generated output is judged on the normalized path, with the repository's
#    own e2e/.gitignore entry in place: a './' before the report changes
#    nothing ────────────────────────────────────────────────────────────────
test_dot_prefixed_report_skipped() {
  local repo out="${TMPROOT}/agents-ref-dot-report.out" rc
  repo="$(make_fixture_repo e2e/.gitignore 'visual/report/\n' AGENTS.md 'AGENTS.md\n`./e2e/visual/report/summary.json`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "the visual report behind ./ must be skipped, got exit ${rc}: $(cat "${out}")"
  grep -q "checked 1 files, 0 references" "${out}" || fail_test "the report should not be counted: $(cat "${out}")"
  echo "PASS: the visual report behind ./ is skipped"
}

# ── ... nor does reaching the report from a sibling directory through '..' ──
test_parent_relative_report_skipped() {
  local repo out="${TMPROOT}/agents-ref-parent-report.out" rc
  repo="$(make_fixture_repo e2e/.gitignore 'visual/report/\n' e2e/generated/AGENTS.md 'AGENTS.md\n`../visual/report/summary.json`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "the visual report reached through .. must be skipped, got exit ${rc}: $(cat "${out}")"
  grep -q "checked 1 files, 0 references" "${out}" || fail_test "the report should not be counted: $(cat "${out}")"
  echo "PASS: the visual report reached through .. is skipped"
}

# ── A path that climbs back out of the report is judged as what it names ────
test_report_escape_missing_fails() {
  local repo out="${TMPROOT}/agents-ref-report-escape.out" rc
  repo="$(make_fixture_repo e2e/.gitignore 'visual/report/\n' AGENTS.md 'AGENTS.md\n`e2e/visual/report/../../missing.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a missing file reached out of the report must fail, got exit 0"
  grep -q 'AGENTS.md:2: broken reference `e2e/visual/report/../../missing.ts`' "${out}" || fail_test "the escaped path must be judged: $(cat "${out}")"
  echo "PASS: a missing file reached out of the report fails"
}

# ── Resolution reads the normalized path too: a path through the report that
#    comes back out resolves although a clean checkout has no report ────────
test_path_through_report_resolves() {
  local repo out="${TMPROOT}/agents-ref-through-report.out" rc
  repo="$(make_fixture_repo e2e/visual/README.md 'README.md\n`e2e/visual/report/../README.md`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "a path through the report back to an existing file should pass, got exit ${rc}: $(cat "${out}")"
  grep -q "1 references, all resolve" "${out}" || fail_test "the path must be judged and resolve: $(cat "${out}")"
  echo "PASS: a path through the report back to an existing file resolves"
}

# ── An install tree above the repository is not its generated output, even
#    when the directory above holds a package.json ──────────────────────────
test_install_tree_outside_repo_fails() {
  local repo out="${TMPROOT}/agents-ref-outside-install.out" rc
  repo="$(make_fixture_repo AGENTS.md 'AGENTS.md\n`../node_modules/pkg/index.js`\n')"
  printf '{}\n' > "${repo}/../package.json"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "an install tree outside the repository must fail, got exit 0"
  grep -q 'AGENTS.md:2: broken reference `../node_modules/pkg/index.js`' "${out}" || fail_test "the outside path must be judged: $(cat "${out}")"
  echo "PASS: an install tree outside the repository fails"
}

test_ignored_lib_missing_reference_fails
test_ignored_lib_present_reference_resolves
test_ignored_tracked_reference_resolves
test_generated_output_skipped
test_generated_output_lookalike_fails
test_coverage_named_source_dir_fails
test_dot_prefixed_report_skipped
test_parent_relative_report_skipped
test_report_escape_missing_fails
test_path_through_report_resolves
test_install_tree_outside_repo_fails

echo "All check-agents-refs.sh ignored-path tests passed."
