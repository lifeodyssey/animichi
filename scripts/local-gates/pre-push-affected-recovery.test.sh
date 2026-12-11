#!/usr/bin/env bash
# SUT: scripts/local-gates/pre-push-affected.sh — the recovery/ whitelist entry
# Behavioral tests for the whitelist's `recovery/` arm: the directory is the
# archived forensic snapshot, not a live surface, so a push touching only
# non-README files under it selects no package and fires no bucket, yet passes
# — while a path whose name merely shares the prefix (`recovery-extra/`) still
# fails closed. A `README.md` under `recovery/` is a different shape: it is
# owned per file by the docs bucket (`README_DOC` in the gate) regardless of
# the whitelist, so it fires the docs checks rather than passing untouched.
# The positive probes a non-README file on purpose: a README.md would pass
# through the docs bucket's per-file coverage either way and could never prove
# the whitelist entry does the owning. The fixture this file shares with the
# gate's other test files is pre-push-fixture.sh.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/pre-push-fixture.sh"

# 1. A change confined to `recovery/` — a file in it at any depth that is not
#    a README.md — is the archived forensic snapshot, not a live surface: no
#    package owns it, no bucket fires for it, and the push passes. Before the
#    whitelist entry this push failed closed with "no gate covers". The probe
#    is a plain .txt file: a README.md fires the docs bucket's coverage
#    regardless, so it can neither prove nor disprove the whitelist entry.
#    `contracts=0` and the absent runner are asserted alongside `docs=0`: the
#    gate routes by regexes that share no anchoring discipline, so a tally the
#    case does not read could silently fire its bucket behind the green.
new_repo
commit_change feature recovery/probe.txt
run_gate < /dev/null
expect_status "whitelisted recovery" 0 "$STATUS"
expect "whitelisted recovery" "packages: (none)" "$OUT"
expect "whitelisted recovery" "docs=0" "$OUT"
expect "whitelisted recovery" "contracts=0" "$OUT"
refute "whitelisted recovery" "no gate covers" "$OUT"
refute "whitelisted recovery" "--filter" "$RECORDED"
refute "whitelisted recovery" "repository-contracts" "$RECORDED"
ok "a non-README file under recovery/ passes with no package or bucket fired"

# 2. The whitelist entry matches the directory prefix exactly, not the word: a
#    path under `recovery-extra/` shares every leading character of the
#    directory's name but is not inside it, so it still fails closed naming
#    itself. An entry loose enough to match by prefix rather than by directory
#    — `recovery` without the slash — would cover this push too.
new_repo
commit_change feature recovery-extra/x.txt
run_gate < /dev/null
expect_status "recovery prefix sibling" 1 "$STATUS"
expect "recovery prefix sibling" "no gate covers" "$OUT"
expect "recovery prefix sibling" "recovery-extra/x.txt" "$OUT"
ok "recovery-extra/ still fails closed, proving the entry matches the directory"

finish
