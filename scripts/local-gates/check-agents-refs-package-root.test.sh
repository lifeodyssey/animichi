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

# ── Directories written relative to the package root, from a README below that
#    root, resolve against it — the gap a document's own directory leaves. The
#    single-segment src/ pins the full-path grounding: only that grounding reads
#    a one-segment directory, so without it src/ would be skipped, not judged ───
test_package_root_relative_dir_resolves() {
  local repo out="${TMPROOT}/agents-ref-pkg-dir.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/src/adapters/outbound/kernel.ts 'export {}\n' pkg/docs/README.md 'README.md\n`src/adapters/outbound/` `src/`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "a present package-root-relative directory should pass, got exit ${rc}: $(cat "${out}")"
  grep -q ", 2 references, all resolve" "${out}" || fail_test "both the nested directory and the single-segment src/ must be judged, not skipped: $(cat "${out}")"
  echo "PASS: present package-root-relative directories (nested and single-segment) resolve against the package root"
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
  grep -q ", 0 references" "${out}" || fail_test "neither should be reported: $(cat "${out}")"
  echo "PASS: an npm subpath and an R2 prefix in a package are ignored"
}

# ── A './'-family prefix advanced to a first real segment that is no directory
#    of ours stays unprovable: './control', and its malformed './/control' and
#    '././control' doubles, all reach the segment 'control' — not a directory
#    here — so none ground, the same as a bare npm subpath ──────────────────────
test_package_export_subpath_skipped() {
  local repo out="${TMPROOT}/agents-ref-pkg-export.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/docs/README.md 'README.md\n`./control` `./runtime` `.//control` `././control`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "a package-export subpath and the malformed './'-family forms must be ignored, got exit ${rc}: $(cat "${out}")"
  grep -q ", 0 references" "${out}" || fail_test "no './'-family prefix grounding on no directory of ours may be reported: $(cat "${out}")"
  echo "PASS: a './' package-export subpath and the malformed './/' and '././' forms are ignored"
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
  grep -q ", 0 references" "${out}" || fail_test "the root is not a package, so neither directory may be judged: $(cat "${out}")"
  echo "PASS: a missing directory outside any package is skipped"
}

# ── A file written relative to the package root resolves against it too, not
#    only a directory ──────────────────────────────────────────────────────────
test_package_root_relative_file_resolves() {
  local repo out="${TMPROOT}/agents-ref-pkg-file.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/src/app.ts 'export {}\n' pkg/docs/README.md 'README.md\n`src/app.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "a present package-root-relative file should pass, got exit ${rc}: $(cat "${out}")"
  grep -q ", 1 references, all resolve" "${out}" || fail_test "the package-root-relative file must resolve, not be reported broken: $(cat "${out}")"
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
  grep -q ", 0 references" "${out}" || fail_test "the report under the package's coverage/ must not be judged: $(cat "${out}")"
  echo "PASS: a package-root-relative generated-output path is skipped"
}

# ── A directory whose first segment exists under the package root but whose
#    intermediate level is gone is broken, not skipped: the first segment anchors
#    the reference to our tree, so the missing tail reads as a moved-away subtree
#    — the card's own src/adapters/outbound/ example, with src/adapters removed ──
test_package_root_relative_missing_intermediate_dir_fails() {
  local repo out="${TMPROOT}/agents-ref-pkg-intermediate.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/src/present.ts 'export {}\n' pkg/docs/README.md 'README.md\n`src/adapters/outbound/`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a directory anchored by a present first segment but missing its middle level must fail, got exit 0: $(cat "${out}")"
  grep -q 'pkg/docs/README.md:2: broken reference `src/adapters/outbound/`' "${out}" || fail_test "output must name the README and candidate: $(cat "${out}")"
  echo "PASS: a package-root-relative directory with a present first segment but a missing intermediate level is broken"
}

# ── A './'-family prefix — a single './', or a malformed './/' or '././' double
#    — is advanced past to the first real segment that grounds the reference: with
#    a package whose src/ exists, each of './src/adapters/gone/',
#    './/src/adapters/gone/' and '././src/adapters/gone/' reads broken, not
#    skipped on the leading dot — the regression this card closes ───────────────
test_dot_slash_family_grounded_missing_dir_fails() {
  local repo out="${TMPROOT}/agents-ref-pkg-dotslash.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/src/adapters/inbound.ts 'export {}\n' pkg/docs/README.md 'README.md\n`./src/adapters/gone/` `.//src/adapters/gone/` `././src/adapters/gone/`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a './'-family grounded directory that is gone must fail the gate, got exit 0: $(cat "${out}")"
  grep -q 'broken reference `./src/adapters/gone/`' "${out}" || fail_test "the single './' trigger must read broken: $(cat "${out}")"
  grep -q 'broken reference `.//src/adapters/gone/`' "${out}" || fail_test "the malformed './/' double must read broken: $(cat "${out}")"
  grep -q 'broken reference `././src/adapters/gone/`' "${out}" || fail_test "the malformed '././' double must read broken: $(cat "${out}")"
  echo "PASS: a './'-family prefix grounds on its first real segment, a missing directory reads broken"
}

# ── A trailing-slash reference asserts a directory: when the path resolves to a
#    plain file, it is broken, not reported resolved ────────────────────────────
test_package_root_relative_dir_reference_to_file_fails() {
  local repo out="${TMPROOT}/agents-ref-pkg-file-as-dir.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/src/adapters/outbound 'not a directory\n' pkg/docs/README.md 'README.md\n`src/adapters/outbound/`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a trailing-slash reference to a plain file must fail the gate, got exit 0: $(cat "${out}")"
  grep -q 'pkg/docs/README.md:2: broken reference `src/adapters/outbound/`' "${out}" || fail_test "a directory reference resolving to a file must be reported broken, not resolved: $(cat "${out}")"
  echo "PASS: a trailing-slash directory reference that resolves to a plain file is broken"
}

# ── A plain file never anchors a trailing-slash directory reference: neither a
#    single-segment file (full-path grounding) nor a first segment that is a file
#    (first-segment grounding) makes the path provable, so both stay skipped —
#    grounding tests a directory, not any node ─────────────────────────────────
test_file_does_not_anchor_a_directory_reference() {
  local repo out="${TMPROOT}/agents-ref-pkg-file-anchor.out" rc
  repo="$(make_fixture_repo pkg/package.json '{}\n' pkg/single 'file\n' pkg/nested 'file\n' pkg/docs/README.md 'README.md\n`single/` `nested/leaf/`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "a directory reference anchored only on a file must stay skipped, got exit ${rc}: $(cat "${out}")"
  grep -q ", 0 references" "${out}" || fail_test "neither a single-segment file nor a file first segment may ground a reference: $(cat "${out}")"
  echo "PASS: a plain file does not anchor a trailing-slash directory reference"
}

# ── A document in no package gets no third base even when a candidate, read as
#    an absolute path, would reach a real file inside the repository: the empty
#    package root must never let a reference escape to the filesystem root ──────
test_root_relative_candidate_is_not_an_absolute_path() {
  local repo out="${TMPROOT}/agents-ref-abs-escape.out" rc real cand
  repo="$(make_fixture_repo docs/target.md 'target\n')"
  real="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "${repo}")"
  cand="${real#/}/docs/target.md"
  add_fixture_file "${repo}" AGENTS.md "AGENTS.md\n\`${cand}\`\n"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a repo-absolute candidate from a doc in no package must not resolve, got exit 0: $(cat "${out}")"
  grep -q "AGENTS.md:2: broken reference \`${cand}\`" "${out}" || fail_test "the absolute-path escape must be reported broken, naming the candidate: $(cat "${out}")"
  echo "PASS: a document in no package does not resolve a candidate that is really a repo-absolute path"
}

test_package_root_relative_dir_resolves
test_package_root_relative_missing_dir_fails
test_package_root_relative_missing_intermediate_dir_fails
test_dot_slash_family_grounded_missing_dir_fails
test_npm_subpath_and_r2_prefix_in_package_skipped
test_package_export_subpath_skipped
test_nested_package_inner_root_wins
test_missing_dir_outside_any_package_skipped
test_package_root_relative_file_resolves
test_package_root_relative_dir_reference_to_file_fails
test_file_does_not_anchor_a_directory_reference
test_package_root_relative_generated_output_skipped
test_root_relative_candidate_is_not_an_absolute_path

echo "All check-agents-refs.sh package-root tests passed."
