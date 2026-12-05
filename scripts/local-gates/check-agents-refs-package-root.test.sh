#!/usr/bin/env bash
# SUT: scripts/local-gates/check-agents-refs.sh
# How check-agents-refs.sh resolves a reference written relative to the package
# a document belongs to — the nearest directory at or above it that holds a
# package.json, below the repository root. A README under a package naming a
# directory relative to that root resolves against it, a third base beside the
# repository root and the document's own directory; a directory missing under
# the package root is then a broken reference, while an npm subpath or an R2
# prefix, grounded on no directory of ours, stays unprovable and skipped. A
# document in no package — the repository root's own package.json does not make
# one — gets no third base. The throwaway repos come from
# check-agents-refs-fixture.sh.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/check-agents-refs-fixture.sh"

# ── A directory written relative to the package root, from a README below that
#    root, resolves against it — the gap a document's own directory leaves ─────
test_package_root_relative_dir_resolves() {
  local repo out="${TMPROOT}/agents-ref-pkg-dir.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/src/adapters/outbound/kernel.ts 'export {}\n' pkg/docs/README.md 'README.md\n`src/adapters/outbound/`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "a present package-root-relative directory should pass, got exit ${rc}: $(cat "${out}")"
  grep -q "1 references, all resolve" "${out}" || fail_test "the package-root-relative directory must be judged, not skipped: $(cat "${out}")"
  echo "PASS: a present package-root-relative directory resolves against the package root"
}

# ── A directory missing under the package root, with its parent present, is a
#    broken reference — not skipped as an unprovable path ──────────────────────
test_package_root_relative_missing_dir_fails() {
  local repo out="${TMPROOT}/agents-ref-pkg-missing.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/src/adapters/inbound.ts 'export {}\n' pkg/docs/README.md 'README.md\n`src/adapters/missing/`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a missing package-root-relative directory should fail the gate, got exit 0"
  grep -q 'pkg/docs/README.md:2: broken reference `src/adapters/missing/`' "${out}" || fail_test "output must name the README and candidate: $(cat "${out}")"
  echo "PASS: a missing package-root-relative directory fails"
}

# ── An npm subpath and an R2 prefix in a package name no repository path:
#    their parent grounds on no directory of ours, so they stay unprovable ─────
test_npm_subpath_and_r2_prefix_in_package_skipped() {
  local repo out="${TMPROOT}/agents-ref-pkg-npm.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/docs/README.md 'README.md\n`drizzle-orm/pg-core` `rollback-backups/`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "an npm subpath and an R2 prefix must be ignored in a package, got exit ${rc}: $(cat "${out}")"
  grep -q "0 references" "${out}" || fail_test "neither should be reported: $(cat "${out}")"
  echo "PASS: an npm subpath and an R2 prefix in a package are ignored"
}

# ── A './' package-export subpath names no directory: its only parent is the
#    package root itself, which does not ground it, so it stays unprovable ─────
test_package_export_subpath_skipped() {
  local repo out="${TMPROOT}/agents-ref-pkg-export.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/docs/README.md 'README.md\n`./control` `./runtime`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "a package-export subpath must be ignored, got exit ${rc}: $(cat "${out}")"
  grep -q "0 references" "${out}" || fail_test "a './' export subpath should not be reported: $(cat "${out}")"
  echo "PASS: a './' package-export subpath is ignored"
}

# ── The nearest package root wins: a directory present only under the outer
#    package is broken against the inner one, while the inner one resolves ─────
test_nested_package_inner_root_wins() {
  local repo out="${TMPROOT}/agents-ref-pkg-nested.out" rc
  repo="$(make_fixture_repo outer/package.json '{}\n' outer/inner/package.json '{}\n' outer/inner/src/local/leaf.ts 'export {}\n' outer/src/outeronly/leaf.ts 'export {}\n' outer/inner/docs/README.md 'README.md\n`src/local/` `src/outeronly/`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a directory present only under the outer package must be broken against the inner root, got exit 0"
  grep -q 'outer/inner/docs/README.md:2: broken reference `src/outeronly/`' "${out}" || fail_test "the inner package root must win over the outer: $(cat "${out}")"
  ! grep -q 'broken reference `src/local/`' "${out}" || fail_test "the inner directory must resolve: $(cat "${out}")"
  echo "PASS: the nearest package root wins over an enclosing one"
}

# ── A document in no package gets no third base: a missing directory whose
#    parent exists at the repository root (src/) stays skipped — the root's own
#    package.json does not make the root a package — and one whose parent exists
#    only on the host (usr/, so /usr) stays skipped too, the empty package root
#    never climbing to the filesystem root ─────────────────────────────────────
test_missing_dir_outside_any_package_skipped() {
  local repo out="${TMPROOT}/agents-ref-pkg-root.out" rc
  repo="$(make_fixture_repo package.json '{}\n' src/present.ts 'export {}\n' AGENTS.md 'AGENTS.md\n`src/missing/` `usr/absent/`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "a missing directory outside any package must stay skipped, got exit ${rc}: $(cat "${out}")"
  grep -q "0 references" "${out}" || fail_test "the root is not a package, so neither directory may be judged: $(cat "${out}")"
  echo "PASS: a missing directory outside any package is skipped"
}

# ── A file written relative to the package root resolves against it too, not
#    only a directory ──────────────────────────────────────────────────────────
test_package_root_relative_file_resolves() {
  local repo out="${TMPROOT}/agents-ref-pkg-file.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/src/app.ts 'export {}\n' pkg/docs/README.md 'README.md\n`src/app.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "a present package-root-relative file should pass, got exit ${rc}: $(cat "${out}")"
  grep -q "1 references, all resolve" "${out}" || fail_test "the package-root-relative file must resolve, not be reported broken: $(cat "${out}")"
  echo "PASS: a present package-root-relative file resolves against the package root"
}

# ── A generated-output path written relative to the package root is skipped on
#    that base too: coverage/ named from a package's doc is the package's own
#    coverage report, which a clean checkout never holds ───────────────────────
test_package_root_relative_generated_output_skipped() {
  local repo out="${TMPROOT}/agents-ref-pkg-generated.out" rc
  repo="$(make_fixture_repo apps/web/package.json '{}\n' apps/web/docs/README.md 'README.md\n`coverage/lcov.info`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "a package-root-relative coverage report must be skipped, got exit ${rc}: $(cat "${out}")"
  grep -q "0 references" "${out}" || fail_test "the report under the package's coverage/ must not be judged: $(cat "${out}")"
  echo "PASS: a package-root-relative generated-output path is skipped"
}

test_package_root_relative_dir_resolves
test_package_root_relative_missing_dir_fails
test_npm_subpath_and_r2_prefix_in_package_skipped
test_package_export_subpath_skipped
test_nested_package_inner_root_wins
test_missing_dir_outside_any_package_skipped
test_package_root_relative_file_resolves
test_package_root_relative_generated_output_skipped

echo "All check-agents-refs.sh package-root tests passed."
