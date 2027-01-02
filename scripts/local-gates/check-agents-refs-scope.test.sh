#!/usr/bin/env bash
# SUT: scripts/local-gates/check-agents-refs.sh
# Which documents check-agents-refs.sh reads: every tracked AGENTS.md, CLAUDE.md
# and path-scoped rule wherever it lives, and every tracked README.md except
# dated history — one in the read-only archive or in an iteration directory
# whose name carries its date, whose code paths record the tree as it stood
# then. A README in an undated iteration directory is read. The throwaway repos
# come from check-agents-refs-fixture.sh.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/check-agents-refs-fixture.sh"

# ── A README is read: a code path it names that does not exist fails ────────
test_readme_missing_reference_fails() {
  local repo out="${TMPROOT}/agents-ref-readme.out" rc
  repo="$(make_fixture_repo pkg/README.md 'README.md\n`src/missing.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a README's missing code path should fail the gate, got exit 0"
  grep -q 'pkg/README.md:2: broken reference `src/missing.ts`' "${out}" || fail_test "output must name the README and candidate: $(cat "${out}")"
  echo "PASS: a missing code path in a README fails"
}

# ── A README of dated history is not read: the archive and an iteration
#    directory named with its date record the tree as it stood, so their
#    paths are never rewritten ─────────────────────────────────────────────
test_dated_history_not_read() {
  local repo out="${TMPROOT}/agents-ref-history.out" rc
  repo="$(make_fixture_repo docs/archive/plans/README.md 'README.md\n`src/gone.ts`\n' docs/iterations/spike-2026-10/README.md 'README.md\n`src/gone.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "dated history must not be read, got exit ${rc}: $(cat "${out}")"
  grep -q "checked 0 files" "${out}" || fail_test "no dated document should be counted: $(cat "${out}")"
  echo "PASS: the archive and a dated iteration directory are not read"
}

# ── An AGENTS.md is read wherever it lives, a dated iteration directory
#    included, although the README beside it is not ─────────────────────────
test_dated_iteration_agents_md_read() {
  local repo out="${TMPROOT}/agents-ref-dated-agents.out" rc
  repo="$(make_fixture_repo docs/iterations/spike-2026-10/README.md 'README.md\n`src/gone.ts`\n' docs/iterations/spike-2026-10/AGENTS.md 'AGENTS.md\n`src/gone.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "an AGENTS.md in a dated iteration directory must be read, got exit 0"
  grep -q 'docs/iterations/spike-2026-10/AGENTS.md:2: broken reference `src/gone.ts`' "${out}" || fail_test "the AGENTS.md must be judged: $(cat "${out}")"
  ! grep -q 'spike-2026-10/README.md' "${out}" || fail_test "the README beside it must not be read: $(cat "${out}")"
  echo "PASS: an AGENTS.md in a dated iteration directory is read, the README beside it is not"
}

# ── An iteration directory without a date is read: a README and an AGENTS.md
#    in it each fail on a path that does not exist ───────────────────────────
test_undated_iteration_missing_references_fail() {
  local repo out="${TMPROOT}/agents-ref-undated.out" rc
  repo="$(make_fixture_repo docs/iterations/current/README.md 'README.md\n`src/gone.ts`\n' docs/iterations/current/AGENTS.md 'AGENTS.md\n`src/gone.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "an undated iteration directory must be read, got exit 0"
  grep -q 'docs/iterations/current/README.md:2: broken reference `src/gone.ts`' "${out}" || fail_test "its README must be judged: $(cat "${out}")"
  grep -q 'docs/iterations/current/AGENTS.md:2: broken reference `src/gone.ts`' "${out}" || fail_test "its AGENTS.md must be judged: $(cat "${out}")"
  echo "PASS: an undated iteration directory is read"
}

# ── The live iteration pointer above those directories is still read ───────
test_iteration_pointer_missing_reference_fails() {
  local repo out="${TMPROOT}/agents-ref-pointer.out" rc
  repo="$(make_fixture_repo docs/iterations/README.md 'README.md\n`src/gone.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "the live iteration pointer must be read, got exit 0"
  grep -q 'docs/iterations/README.md:2: broken reference `src/gone.ts`' "${out}" || fail_test "output must name the pointer and candidate: $(cat "${out}")"
  echo "PASS: the live iteration pointer is read"
}

# ── A tracked context doc deleted from the working tree is not read ────────
test_deleted_context_doc_skipped() {
  local repo out="${TMPROOT}/agents-ref-deleted.out" rc
  repo="$(make_fixture_repo retired/AGENTS.md 'AGENTS.md\n`missing/path.md`\n')"
  rm "${repo}/retired/AGENTS.md"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -eq 0 ] || fail_test "deleted context docs must be ignored, got exit ${rc}: $(cat "${out}")"
  grep -q "0 files, 0 references" "${out}" || fail_test "deleted context doc must not be counted: $(cat "${out}")"
  echo "PASS: deleted tracked context doc is ignored"
}

# ── Rulesync source rules and generated .agents rules are read too ──────────
test_rulesync_and_agents_rules_read() {
  local repo out="${TMPROOT}/agents-ref-rulesync.out" rc
  repo="$(make_fixture_repo .rulesync/rules/ci.md 'rule\n`src/missing-a.ts`\n' .agents/rules/ci.md 'rule\n`src/missing-b.ts`\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "rulesync and .agents rules must be read, got exit 0"
  grep -q '.rulesync/rules/ci.md:2: broken reference `src/missing-a.ts`' "${out}" || fail_test "the .rulesync rule must be judged: $(cat "${out}")"
  grep -q '.agents/rules/ci.md:2: broken reference `src/missing-b.ts`' "${out}" || fail_test "the .agents rule must be judged: $(cat "${out}")"
  echo "PASS: .rulesync/rules and .agents/rules are read"
}

test_user_home_rejected() {
  local repo out="${TMPROOT}/agents-ref-home.out" rc
  repo="$(make_fixture_repo AGENTS.md 'Personal home /Users/example\n')"
  rc="$(run_check "${repo}" "${out}")"
  [ "${rc}" -ne 0 ] || fail_test "a personal home must fail without a trailing slash"
  grep -q 'Machine-specific context in AGENTS.md' "${out}" || fail_test "expected the leaking file to be named"
}

test_user_home_rejected
test_readme_missing_reference_fails
test_dated_history_not_read
test_dated_iteration_agents_md_read
test_undated_iteration_missing_references_fail
test_iteration_pointer_missing_reference_fails
test_deleted_context_doc_skipped
test_rulesync_and_agents_rules_read

echo "All check-agents-refs.sh scope tests passed."
