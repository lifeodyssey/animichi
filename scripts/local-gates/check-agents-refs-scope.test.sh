#!/usr/bin/env bash
# SUT: scripts/local-gates/check-agents-refs.sh
# Which documents check-agents-refs.sh reads: every tracked AGENTS.md, CLAUDE.md
# and README.md and the path-scoped rules, except dated history — the read-only
# archive and each per-iteration directory, whose code paths record the tree as
# it stood then. The throwaway repos come from check-agents-refs-fixture.sh.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/check-agents-refs-fixture.sh"

# ── A README is read: a code path it names that does not exist fails ────────
test_readme_missing_reference_fails() {
  local repo out="${TMPROOT}/agents-ref-readme.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/pkg"
  printf 'README.md\n`src/missing.ts`\n' > "${repo}/pkg/README.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -ne 0 ] || fail_test "a README's missing code path should fail the gate, got exit 0"
  grep -q 'pkg/README.md:2: broken reference `src/missing.ts`' "${out}" || fail_test "output must name the README and candidate: $(cat "${out}")"
  echo "PASS: a missing code path in a README fails"
}

# ── Dated history is not read: the archive and a per-iteration directory
#    record the tree as it stood, so their paths are never rewritten ─────────
test_dated_history_not_read() {
  local repo out="${TMPROOT}/agents-ref-history.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/docs/archive/plans" "${repo}/docs/iterations/spike-2026-10"
  printf 'README.md\n`src/gone.ts`\n' > "${repo}/docs/archive/plans/README.md"
  printf 'README.md\n`src/gone.ts`\n' > "${repo}/docs/iterations/spike-2026-10/README.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "dated history must not be read, got exit ${rc}: $(cat "${out}")"
  grep -q "checked 0 files" "${out}" || fail_test "no dated document should be counted: $(cat "${out}")"
  echo "PASS: the archive and the per-iteration directories are not read"
}

# ── The live iteration pointer above those directories is still read ───────
test_iteration_pointer_missing_reference_fails() {
  local repo out="${TMPROOT}/agents-ref-pointer.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/docs/iterations"
  printf 'README.md\n`src/gone.ts`\n' > "${repo}/docs/iterations/README.md"
  commit_fixture "${repo}"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -ne 0 ] || fail_test "the live iteration pointer must be read, got exit 0"
  grep -q 'docs/iterations/README.md:2: broken reference `src/gone.ts`' "${out}" || fail_test "output must name the pointer and candidate: $(cat "${out}")"
  echo "PASS: the live iteration pointer is read"
}

# ── A tracked context doc deleted from the working tree is not read ────────
test_deleted_context_doc_skipped() {
  local repo out="${TMPROOT}/agents-ref-deleted.out" rc
  repo="$(mktemp -d "${TMPROOT}/repo.XXXXXX")"
  mkdir -p "${repo}/retired"
  printf 'AGENTS.md\n`missing/path.md`\n' > "${repo}/retired/AGENTS.md"
  commit_fixture "${repo}"
  rm "${repo}/retired/AGENTS.md"
  rc="$(run_check "${repo}" "${out}")"; rm -rf "${repo}"
  [ "${rc}" -eq 0 ] || fail_test "deleted context docs must be ignored, got exit ${rc}: $(cat "${out}")"
  grep -q "0 files, 0 references" "${out}" || fail_test "deleted context doc must not be counted: $(cat "${out}")"
  echo "PASS: deleted tracked context doc is ignored"
}

test_readme_missing_reference_fails
test_dated_history_not_read
test_iteration_pointer_missing_reference_fails
test_deleted_context_doc_skipped

echo "All check-agents-refs.sh scope tests passed."
