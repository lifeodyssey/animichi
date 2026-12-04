#!/usr/bin/env bash
# SUT: scripts/local-gates/pre-push-affected.sh — the base a push's diff is taken against
# Behavioral tests for the diff's base: the merge base with origin/main, narrowed to the
# pushed ref's remote sha only when that sha already holds the merge base. On 2026-12-03 a branch
# of three documents that had merged main was pushed for the first time; the gate took pre-commit's
# starting point, the main the branch forked from, as its base, and the lockfile main had changed
# since then selected all 14 packages. The fixture is pre-push-fixture.sh.
#
# The ways the base can be wrong, one case each:
#   1. a starting point older than the merge base — pre-commit's, for a branch the remote has never
#      seen — replaces it, and main's own changes are gated (the incident);
#   2. the remote sha of a branch pushed before it merged main replaces it, the same way;
#   3. the fallback to the merge base loses a change of the branch's own: a file the merge commit's
#      conflict resolution wrote;
#   4. the fix drops the narrowing where it is real — a remote sha that holds the merge base;
#   5. the commit-message walk follows the diff's fallen-back base and reads commits the remote has.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/pre-push-fixture.sh"

[ -x "$REAL_COMMITLINT" ] ||
  { printf 'FAIL: %s is not installed — run pnpm install first\n' "$REAL_COMMITLINT" >&2; exit 1; }

advance_main() { # <path>... — main writes each path and commits; origin/main follows; back on feature
  local path
  git -C "$REPO" checkout -q main
  for path in "$@"; do mkdir -p "$REPO/$(dirname "$path")"; printf 'main\n' > "$REPO/$path"; done
  git -C "$REPO" add -A
  git -C "$REPO" commit -qm 'fix(catalog): probe main'
  git -C "$REPO" update-ref refs/remotes/origin/main main
  git -C "$REPO" checkout -q feature
}

merge_main() { git -C "$REPO" merge -q --no-ff main -m "Merge branch 'main' into feature"; }

merge_main_resolving() { # <path> — the merge stops on a conflict in <path>, resolved with new text
  local stopped=0
  git -C "$REPO" merge -q --no-ff main -m "Merge branch 'main' into feature" >/dev/null 2>&1 || stopped=$?
  expect_status "the merge stops on its conflict" 1 "$stopped"
  printf 'resolved\n' > "$REPO/$1"
  git -C "$REPO" add -- "$1"
  git -C "$REPO" commit -qm "Merge branch 'main' into feature"
}

# 1. The incident. pre-commit eats the hook's stdin and exports PRE_COMMIT_FROM_REF: for a branch
#    the remote has never seen, the parent of its oldest commit no remote ref has — here the main
#    the branch forked from, older than the merge base. The diff stays the branch's own document.
new_repo
forked="$(git -C "$REPO" rev-parse main)"
commit_change feature docs/a.md
advance_main pnpm-lock.yaml
merge_main
head_sha="$(git -C "$REPO" rev-parse HEAD)"
gate_env "PRE_COMMIT_TO_REF=$head_sha" "PRE_COMMIT_FROM_REF=$forked"
run_gate < /dev/null
gate_env GATE_PROBE=1
expect_status "first push after merging main" 0 "$STATUS"
expect "first push after merging main" "packages: (none)" "$OUT"
expect "first push after merging main" "deps=0 docs=1" "$OUT"
expect "first push after merging main" "check-spec-references" "$RECORDED"
refute "first push after merging main" "--filter" "$RECORDED"
ok "a first push after merging main gates the branch's own document, not main's lockfile"

# 2. A branch already pushed, then merged with a main that changed the lockfile. Its remote sha
#    is its own commit and does not hold the merge base, so the diff is the branch's net change
#    against the new main (替身 2026-12-04 代定): main's lockfile is not gated again.
new_repo
commit_change feature docs/a.md
pushed="$(git -C "$REPO" rev-parse HEAD)"
advance_main pnpm-lock.yaml
merge_main
head_sha="$(git -C "$REPO" rev-parse HEAD)"
run_gate <<< "refs/heads/feature $head_sha refs/heads/feature $pushed"
expect_status "re-push after merging main" 0 "$STATUS"
expect "re-push after merging main" "packages: (none)" "$OUT"
expect "re-push after merging main" "deps=0 docs=1" "$OUT"
refute "re-push after merging main" "--filter" "$RECORDED"
ok "a pushed docs branch that merged main selects only the docs bucket"

# 3. The same re-push, where main also wrote the file the branch added and the merge commit
#    resolved the conflict with text of its own: that file is the branch's change, so its package
#    is selected — and the lockfile beside it in main's commit still is not.
new_repo
commit_change feature workers/users/src/u.ts
pushed="$(git -C "$REPO" rev-parse HEAD)"
advance_main workers/users/src/u.ts pnpm-lock.yaml
merge_main_resolving workers/users/src/u.ts
head_sha="$(git -C "$REPO" rev-parse HEAD)"
run_gate <<< "refs/heads/feature $head_sha refs/heads/feature $pushed"
expect_status "conflict resolution" 0 "$STATUS"
expect "conflict resolution" "packages: users |" "$OUT"
expect "conflict resolution" "deps=0" "$OUT"
expect "conflict resolution" "--filter ...users run --if-present test" "$RECORDED"
ok "a package file the merge's conflict resolution wrote selects that package"

# 4. Where the remote sha holds the merge base it is the tighter base, so the push after one that
#    gated catalog gates only its new document — with main moved on, unmerged: what the remote sha
#    has to hold is the merge base, not origin/main.
new_repo
commit_change feature workers/catalog/src/x.ts
pushed="$(git -C "$REPO" rev-parse HEAD)"
advance_main workers/users/src/u.ts
commit_message 'fix(catalog): probe the narrowed push' docs/b.md
head_sha="$(git -C "$REPO" rev-parse HEAD)"
run_gate <<< "refs/heads/feature $head_sha refs/heads/feature $pushed"
expect_status "narrowed re-push" 0 "$STATUS"
expect "narrowed re-push" "packages: (none)" "$OUT"
expect "narrowed re-push" "docs=1" "$OUT"
refute "narrowed re-push" "--filter" "$RECORDED"
ok "a remote sha that holds the merge base narrows the diff to what the remote has not seen"

# 5. The walk does not follow the base. The branch's first message is one the repository rejects
#    and the remote already has it; after main is merged in, the diff's base falls back to the
#    merge base, which reaches that commit again — the walk still starts after the remote sha.
new_repo
git -C "$REPO" checkout -q -B feature main
commit_message 'fix: wip' workers/catalog/src/x.ts
pushed="$(git -C "$REPO" rev-parse HEAD)"
advance_main workers/users/src/u.ts
merge_main
head_sha="$(git -C "$REPO" rev-parse HEAD)"
run_gate <<< "refs/heads/feature $head_sha refs/heads/feature $pushed"
expect_status "walk after the fallback" 0 "$STATUS"
expect "walk after the fallback" "pnpm exec commitlint --to $head_sha^!" "$RECORDED"
refute "walk after the fallback" "--to $pushed^!" "$RECORDED"
refute "walk after the fallback" "pre-push: commitlint rejected" "$OUT"
ok "the walk reads only the commits the push adds, wherever the diff's base falls"

finish
