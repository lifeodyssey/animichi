#!/usr/bin/env bash
# SUT: scripts/local-gates/pre-push-affected.sh — the base a push's diff is taken against
# Behavioral tests for the diff's base: the merge base with origin/main, narrowed to the
# pushed ref's remote sha only when that sha already holds the merge base, and taken from the oldest
# record when one push carries several. On 2026-12-03 a branch of three documents that had merged
# main was pushed for the first time; the gate took pre-commit's starting point, the main the branch
# forked from, as its base, and the lockfile main had changed since then selected all 14 packages.
# The fixture is pre-push-fixture.sh.
#
# The ways the base can be wrong, one case each:
#   1. a starting point older than the merge base — pre-commit's, for a branch the remote has never
#      seen — replaces it, and main's own changes are gated (the incident);
#   2. the remote sha of a branch pushed before it merged main replaces it, the same way;
#   3. the fallback to the merge base loses a change of the branch's own: a file the merge commit's
#      conflict resolution wrote;
#   4. the fix drops the narrowing where it is real — a remote sha that holds the merge base;
#   5. the commit-message walk follows the diff's fallen-back base and reads commits the remote has;
#   6. one HEAD pushed to two refs is gated from the newer remote tip, or from whichever record git
#      listed last, and the commits only the older ref lacks go unselected and unread;
#   7. a record whose remote sha is no commit of HEAD's — a ref the push creates — is passed over
#      instead of standing for the merge base, and the record beside it narrows the push;
#   8. a push of deletions alone, which no record narrows, loses the merge base and reads nothing.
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

new_two_tip_repo() { # a branch whose older tip has a catalog commit, its newer a users one, HEAD a document
  new_repo
  commit_change feature workers/catalog/src/x.ts
  older="$(git -C "$REPO" rev-parse HEAD)"
  commit_message 'fix(users): probe the newer tip' workers/users/src/u.ts
  newer="$(git -C "$REPO" rev-parse HEAD)"
  commit_message 'docs(repo): probe the push to two refs' docs/a.md
  head_sha="$(git -C "$REPO" rev-parse HEAD)"
}

expect_gated_from_older_tip() { # <order> — what the older tip lacks is selected and read, nothing before it
  expect_status "$1" 0 "$STATUS"
  expect "$1" "packages: users |" "$OUT"
  expect "$1" "pnpm exec commitlint --to $newer^!" "$RECORDED"
  expect "$1" "pnpm exec commitlint --to $head_sha^!" "$RECORDED"
  refute "$1" "--to $older^!" "$RECORDED"
  ok "one HEAD pushed to two refs, $1, is gated from the older remote tip"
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

# 6. One HEAD pushed to two refs whose remote tips differ: `git push origin feature feature:backup`
#    hands the gate one record per ref. A commit either ref lacks is new to the remote, so the push
#    is gated from the older tip, whichever record git lists first: the users commit only the newer
#    tip has is selected and read, and the catalog commit both tips have is neither.
new_two_tip_repo
run_gate < <(printf '%s\n' "refs/heads/feature $head_sha refs/heads/feature $newer" \
                           "refs/heads/feature $head_sha refs/heads/backup $older")
expect_gated_from_older_tip "newer tip first"

new_two_tip_repo
run_gate < <(printf '%s\n' "refs/heads/feature $head_sha refs/heads/backup $older" \
                           "refs/heads/feature $head_sha refs/heads/feature $newer")
expect_gated_from_older_tip "older tip first"

# 7. A push that creates a ref beside one the remote has: `git push origin feature feature:copy`
#    for a new `copy`. Its zero sha is no commit of HEAD's, so the merge base stands in for it, as on
#    any first push, and is the oldest: the catalog commit `feature` already has is new to `copy`,
#    so catalog is selected and its commit read.
new_repo
commit_change feature workers/catalog/src/x.ts
pushed="$(git -C "$REPO" rev-parse HEAD)"
commit_message 'docs(repo): probe the new ref' docs/b.md
head_sha="$(git -C "$REPO" rev-parse HEAD)"
run_gate < <(printf '%s\n' "refs/heads/feature $head_sha refs/heads/feature $pushed" \
                           "refs/heads/feature $head_sha refs/heads/copy $ZERO")
expect_status "new ref beside a pushed one" 0 "$STATUS"
expect "new ref beside a pushed one" "packages: catalog |" "$OUT"
expect "new ref beside a pushed one" "pnpm exec commitlint --to $pushed^!" "$RECORDED"
ok "a ref the push creates is gated from the merge base, beside a ref the remote has"

# 8. A push of deletions alone (`git push origin :old`) carries no content, so no record narrows
#    and the branch is gated from the merge base, as on a run with no record at all.
new_repo
commit_change feature workers/catalog/src/x.ts
head_sha="$(git -C "$REPO" rev-parse HEAD)"
run_gate <<< "(delete) $ZERO refs/heads/old $head_sha"
expect_status "deletions alone" 0 "$STATUS"
expect "deletions alone" "packages: catalog |" "$OUT"
expect "deletions alone" "pnpm exec commitlint --to $head_sha^!" "$RECORDED"
ok "a push of deletions alone is gated from the merge base"

finish
