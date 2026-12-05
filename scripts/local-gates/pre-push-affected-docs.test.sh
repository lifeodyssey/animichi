#!/usr/bin/env bash
# SUT: scripts/local-gates/pre-push-affected.sh — the docs bucket a README selects
# Behavioral tests for the docs bucket's README routing: a README is a
# documentation change wherever it lives, so a push that touches a package's own
# README must select the docs bucket and run its four checks here rather than
# wait for CI's `docs` job — the scope check-agents-refs.sh already reads. The
# fixture this file shares with pre-push-affected.test.sh is pre-push-fixture.sh,
# which stubs those four checks: a case reads the invocation off the record.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/pre-push-fixture.sh"

# 1. A README nested inside a package — at any depth, not only its root — is a
#    documentation change, so the docs bucket fires and runs check-agents-refs.sh
#    on it. Before this, only docs/, .claude/ and root *.md did, so a change to a
#    package's README ran that package's own suite but never this check (#2161's
#    README scope reached check-agents-refs.sh but not the pre-push router).
new_repo
commit_change feature workers/catalog/src/application/README.md
run_gate < /dev/null
expect_status "nested readme" 0 "$STATUS"
expect "nested readme" "docs=1" "$OUT"
expect "nested readme" "check-agents-refs" "$RECORDED"
refute "nested readme" "no gate covers" "$OUT"
ok "a README nested inside a package fires the docs bucket"

# 2. Only a path ending in `README.md` does: an ordinary .md beside source and a
#    localized `README.ja.md` do not, so they leave the docs bucket where it was
#    (docs=0, no docs checks), gated by their package alone. A match wide enough
#    to catch every source .md, or every `README*.md` (`README.ja.md` among
#    them), would run the docs checks on pushes that should not.
new_repo
commit_change feature workers/catalog/src/x.ts workers/catalog/src/notes.md workers/catalog/README.ja.md
run_gate < /dev/null
expect_status "ordinary and localized md" 0 "$STATUS"
expect "ordinary and localized md" "docs=0" "$OUT"
refute "ordinary and localized md" "check-agents-refs" "$RECORDED"
ok "an ordinary .md and a localized README variant do not fire the docs bucket"

# 3. The match is check-agents-refs.sh's `*README.md` pathspec, not a bare
#    basename: a nested path ending in `README.md` without being exactly it
#    (`API-README.md`) also fires the bucket, so the files that CI check reads
#    are reference-checked locally too. Root-level names already reach the tally
#    through the `[^/]+\.md$` arm, so this probes a nested one.
new_repo
commit_change feature workers/catalog/src/API-README.md
run_gate < /dev/null
expect_status "suffix readme" 0 "$STATUS"
expect "suffix readme" "docs=1" "$OUT"
expect "suffix readme" "check-agents-refs" "$RECORDED"
refute "suffix readme" "no gate covers" "$OUT"
ok "a nested path ending in README.md fires the docs bucket, matching the checker"

finish
