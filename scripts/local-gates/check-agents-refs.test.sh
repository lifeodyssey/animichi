#!/usr/bin/env bash
# SUT: scripts/local-gates/check-agents-refs.sh
# Behavioral tests for check-agents-refs.sh: which backtick spans count as
# references, and whether a reference resolves. Which documents it reads is
# check-agents-refs-scope.test.sh; how it judges a path .gitignore matches is
# check-agents-refs-ignored.test.sh. The throwaway repos come from
# check-agents-refs-fixture.sh.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/check-agents-refs-fixture.sh"

# ── Case 10: '..'-escape that resolves OUTSIDE the repo (parent dir) must not
#    count as resolved — the canonicalized path must stay under the repo root ──
test_parent_escape_not_resolved() {
  local repo out="${TMPROOT}/agents-ref-case10.out" rc esc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  esc="agents-ref-escape-$$.md"
  printf 'escape doc\n' > "${repo}/../${esc}"
  printf 'AGENTS.md\n`../%s`\n' "${esc}" > "${repo}/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"
  rm -rf "${repo}" "${repo}/../${esc}"
  [ "${rc}" -ne 0 ] || fail_test "parent-directory escape must not resolve, got exit 0"
  grep -q "AGENTS.md:2: broken reference \`../${esc}\`" "${out}" || fail_test "escape reference must be reported as broken: $(cat "${out}")"
  echo "PASS: parent-directory escape reference is not resolved"
}

# ── Case 1: root-relative reference to an existing file -> passes ──────────
test_root_relative_existing_passes() {
  local repo out="${TMPROOT}/agents-ref-case1.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/docs"; printf 'root doc\n' > "${repo}/docs/root.md"
  printf 'AGENTS.md\n`docs/root.md`\n' > "${repo}/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "existing root-relative reference should pass, got exit ${rc}: $(cat "${out}")"
  grep -q "all resolve" "${out}" || fail_test "missing one-line summary in output"
  echo "PASS: root-relative existing reference passes"
}

# ── Case 2: reference to a missing path -> fails, naming file + candidate ───
test_missing_reference_fails() {
  local repo out="${TMPROOT}/agents-ref-case2.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/docs"; printf 'root doc\n' > "${repo}/docs/root.md"
  printf 'AGENTS.md\n`docs/missing.md`\n' > "${repo}/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -ne 0 ] || fail_test "missing reference should fail the gate, got exit 0"
  grep -q 'AGENTS.md:2: broken reference `docs/missing.md`' "${out}" || fail_test "output must name the file and candidate: $(cat "${out}")"
  echo "PASS: missing reference fails and names file + candidate"
}

# ── Case 3: URL, glob, <placeholder>, and bare command in backticks are all
#    ignored (no false positives, like agnix's 63%) ─────────────────────────
test_ignored_candidates_skipped() {
  local repo out="${TMPROOT}/agents-ref-case3.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  printf 'AGENTS.md\n`https://example.com/x` `*.yml` `<placeholder>` `git status` `git`\n' > "${repo}/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "URL/glob/placeholder/command references must be ignored, got exit ${rc}: $(cat "${out}")"
  grep -q "0 references" "${out}" || fail_test "every candidate should have been ignored: $(cat "${out}")"
  echo "PASS: URL, glob, placeholder, and bare command references are ignored"
}

# ── Case 4: reference resolvable only relative to the file's own directory
#    (sibling file) -> passes ────────────────────────────────────────────────
test_file_relative_sibling_passes() {
  local repo out="${TMPROOT}/agents-ref-case4.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/nested"; printf 'sibling doc\n' > "${repo}/nested/sibling.md"
  printf 'AGENTS.md\n`sibling.md`\n' > "${repo}/nested/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "sibling reference should pass, got exit ${rc}: $(cat "${out}")"
  grep -q "all resolve" "${out}" || fail_test "missing one-line summary in output"
  echo "PASS: file-relative sibling reference passes"
}

# ── Case 5: '@'-prefixed scoped npm package -> ignored ──────────────────────
test_scoped_npm_package_skipped() {
  local repo out="${TMPROOT}/agents-ref-case5.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  printf 'AGENTS.md\n`@animichi/contract`\n' > "${repo}/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "scoped npm package must be ignored, got exit ${rc}: $(cat "${out}")"
  grep -q "0 references" "${out}" || fail_test "scoped npm package should not be reported: $(cat "${out}")"
  echo "PASS: '@'-prefixed scoped npm package is ignored"
}

# ── Case 6: '/'-prefixed URL path -> ignored ────────────────────────────────
test_absolute_url_path_skipped() {
  local repo out="${TMPROOT}/agents-ref-case6.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  printf 'AGENTS.md\n`/.well-known/jwks.json`\n' > "${repo}/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "absolute URL path must be ignored, got exit ${rc}: $(cat "${out}")"
  grep -q "0 references" "${out}" || fail_test "absolute URL path should not be reported: $(cat "${out}")"
  echo "PASS: '/'-prefixed URL path is ignored"
}

# ── Case 7: bare filename without a '/' -> ignored (too ambiguous) ──────────
test_bare_filename_skipped() {
  local repo out="${TMPROOT}/agents-ref-case7.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  printf 'AGENTS.md\n`ci.yml`\n' > "${repo}/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "bare filename must be ignored, got exit ${rc}: $(cat "${out}")"
  grep -q "0 references" "${out}" || fail_test "bare filename should not be reported: $(cat "${out}")"
  echo "PASS: bare filename without '/' is ignored"
}

# ── Case 8: extensionless last segment that is not a directory -> ignored ───
test_extensionless_nondirectory_skipped() {
  local repo out="${TMPROOT}/agents-ref-case8.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  printf 'AGENTS.md\n`drizzle-orm/pg-core` `rollback-backups/`\n' > "${repo}/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "extensionless non-directory must be ignored, got exit ${rc}: $(cat "${out}")"
  grep -q "0 references" "${out}" || fail_test "extensionless non-directory should not be reported: $(cat "${out}")"
  echo "PASS: extensionless non-directory reference is ignored"
}

# ── An environment assignment and a container image tag name no repository
#    path: a '=' is a value, and so is a ':' that is not a line suffix ───────
test_assignment_and_image_tag_skipped() {
  local repo out="${TMPROOT}/agents-ref-values.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  printf 'AGENTS.md\n`DOCKER_SOCKET=/var/run/docker.sock` `mcr.microsoft.com/playwright:v1.62.0-noble`\n' > "${repo}/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "assignment and image tag must be ignored, got exit ${rc}: $(cat "${out}")"
  grep -q "0 references" "${out}" || fail_test "assignment and image tag should not be reported: $(cat "${out}")"
  echo "PASS: an environment assignment and an image tag are ignored"
}

# ── A ':line' suffix points into a file; the file is what must resolve ──────
test_line_suffix_judged_by_its_file() {
  local repo out="${TMPROOT}/agents-ref-line.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/docs"; printf 'root doc\n' > "${repo}/docs/root.md"
  printf 'AGENTS.md\n`docs/root.md:3-4`\n' > "${repo}/AGENTS.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "a line suffix on an existing file should pass, got exit ${rc}: $(cat "${out}")"
  grep -q "1 references, all resolve" "${out}" || fail_test "the file behind the line suffix must be judged: $(cat "${out}")"
  echo "PASS: a line suffix is judged by the file it points into"
}

test_root_relative_existing_passes
test_missing_reference_fails
test_ignored_candidates_skipped
test_file_relative_sibling_passes
test_scoped_npm_package_skipped
test_absolute_url_path_skipped
test_bare_filename_skipped
test_extensionless_nondirectory_skipped
test_assignment_and_image_tag_skipped
test_line_suffix_judged_by_its_file
test_parent_escape_not_resolved

echo "All check-agents-refs.sh behavioral tests passed."
