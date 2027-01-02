#!/usr/bin/env bash
# SUT: scripts/local-gates/pre-push-affected.sh — the docs bucket a README selects
# Behavioral tests for the docs bucket's README routing: a README is a
# documentation change wherever it lives, so a push that touches a package's own
# README must select the docs bucket and run its checks here rather than
# wait for CI's `docs` job — the scope check-agents-refs.sh already reads. Those
# checks are also what owns a README no package or whitelist entry does,
# so one under an unowned directory passes rather than failing closed — while
# its unowned neighbor still does. The fixture this file shares with
# pre-push-affected.test.sh is pre-push-fixture.sh, which stubs those
# checks: a case reads the invocation off the record.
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
#    (docs=0, no docs checks), gated by their package alone. The same holds
#    outside every package: a localized README and a path that merely contains
#    the name without ending in it (`README.md.bak`, `xREADME`) still fail
#    closed there. `nowhere/` is a directory no package, bucket or whitelist
#    entry owns — it stands in for any unowned directory in the tree. A match wide enough to catch every source .md, every
#    `README*.md` (`README.ja.md` among them), or every path holding `README`
#    would run the docs checks — and cover the ownership — of pushes that
#    should not.
new_repo
commit_change feature workers/catalog/src/x.ts workers/catalog/src/notes.md workers/catalog/README.ja.md
run_gate < /dev/null
expect_status "ordinary and localized md" 0 "$STATUS"
expect "ordinary and localized md" "docs=0" "$OUT"
refute "ordinary and localized md" "check-agents-refs" "$RECORDED"
ok "an ordinary .md and a localized README variant do not fire the docs bucket"

new_repo
commit_change feature nowhere/README.ja.md nowhere/README.md.bak nowhere/xREADME
run_gate < /dev/null
expect_status "unowned readme-shaped" 1 "$STATUS"
expect "unowned readme-shaped" "no gate covers" "$OUT"
expect "unowned readme-shaped" "nowhere/README.ja.md" "$OUT"
expect "unowned readme-shaped" "nowhere/README.md.bak" "$OUT"
expect "unowned readme-shaped" "nowhere/xREADME" "$OUT"
refute "unowned readme-shaped" "check-agents-refs" "$RECORDED"
ok "README-shaped paths that do not end in README.md still fail closed outside a package"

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

# 4. The other half of the same routing: a README outside every workspace
#    package and outside the whitelist (`nowhere/` stands in for such a
#    directory) is still a documentation change the
#    four checks own — check-agents-refs.sh reads every tracked README. So the
#    push passes with the docs bucket's four checks run, rather than failing
#    closed with "no gate covers". Failing the push here is what the uncovered
#    README did before.
new_repo
commit_change feature nowhere/pr-1164/README.md
run_gate < /dev/null
expect_status "out-of-package readme" 0 "$STATUS"
expect "out-of-package readme" "docs=1" "$OUT"
for check in agents-refs docs-paths root-allowlist spec-references; do
  expect "out-of-package readme" "check-$check" "$RECORDED"
done
refute "out-of-package readme" "no gate covers" "$OUT"
ok "a README outside every package and the whitelist is owned by the docs checks"

# 5. Ownership is per file, not per directory: the coverage a README gains is
#    its own match alone, so a neighbor that is not a README still fails closed
#    naming itself — in the same push as the README it must not ride on, and on
#    its own. A cover wide enough for the directory, or for the path that names
#    the suffix without ending in it, lets this one through.
new_repo
commit_change feature nowhere/pr-1164/README.md nowhere/pr-1164/notes.txt
run_gate < /dev/null
expect_status "readme's unowned neighbor" 1 "$STATUS"
expect "readme's unowned neighbor" "no gate covers" "$OUT"
expect "readme's unowned neighbor" "nowhere/pr-1164/notes.txt" "$OUT"
refute "readme's unowned neighbor" "nowhere/pr-1164/README.md" "$OUT"
new_repo
commit_change feature nowhere/pr-1164/notes.txt
run_gate < /dev/null
expect_status "unowned neighbor alone" 1 "$STATUS"
expect "unowned neighbor alone" "no gate covers" "$OUT"
expect "unowned neighbor alone" "nowhere/pr-1164/notes.txt" "$OUT"
refute "unowned neighbor alone" "check-agents-refs" "$RECORDED"
ok "a non-README in the same unowned directory still fails closed"

# 6. The whitelist's own READMEs change nothing: `supabase/` is already a
#    whitelist entry, so its README passed before it counted as documentation
#    and passes now — still firing the docs bucket, since the path does end in
#    README.md.
new_repo
commit_change feature supabase/README.md
run_gate < /dev/null
expect_status "whitelisted readme" 0 "$STATUS"
expect "whitelisted readme" "docs=1" "$OUT"
expect "whitelisted readme" "check-agents-refs" "$RECORDED"
refute "whitelisted readme" "no gate covers" "$OUT"
ok "a whitelisted README still passes, firing the docs bucket as before"

# 7. Rulesync rule sources (`rulesync.jsonc`, `.rulesync/**`) and generated
#    Antigravity rules (`.agents/**`) fire the docs bucket with no package
#    selected, matching `.claude/**`, while lookalike prefixes fail closed.
new_repo
commit_change feature rulesync.jsonc .rulesync/rules/ci.md .agents/rules/ci.md
run_gate < /dev/null
expect_status "rulesync and agents rules" 0 "$STATUS"
expect "rulesync and agents rules" "packages: (none)" "$OUT"
expect "rulesync and agents rules" "docs=3" "$OUT"
for check in rulesync-drift agents-refs docs-paths root-allowlist spec-references; do
  expect "rulesync and agents rules" "check-$check" "$RECORDED"
done
refute "rulesync and agents rules" "no gate covers" "$OUT"

new_repo
commit_change feature .rulesync-extra/ci.md .agents-extra/ci.md rulesync.jsonc.bak
run_gate < /dev/null
expect_status "rulesync lookalikes" 1 "$STATUS"
expect "rulesync lookalikes" "no gate covers" "$OUT"
expect "rulesync lookalikes" ".rulesync-extra/ci.md" "$OUT"
expect "rulesync lookalikes" ".agents-extra/ci.md" "$OUT"
expect "rulesync lookalikes" "rulesync.jsonc.bak" "$OUT"
ok "rulesync and .agents rules fire the docs bucket while lookalikes fail closed"

finish
