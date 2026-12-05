#!/usr/bin/env bash
# SUT: scripts/local-gates/pre-push-affected.sh — how the records of one push combine
# Behavioral tests for a push that carries several records. git hands the hook one record per
# pushed ref; each stands for what the remote already has of its ref — its remote sha, or the merge
# base for one outside HEAD's history — and the push is gated from what all of them hold, their best
# common ancestors, found over the whole set at once. A single record's base is the subject of
# pre-push-affected-base.test.sh; the fixture is pre-push-fixture.sh.
#
# The ways the combination can be wrong, one case each:
#   1. one HEAD pushed to two refs is gated from the newer remote tip, or from whichever record git
#      listed last, and the commits only the older ref lacks go unselected and unread;
#   2. a record whose remote sha is no commit of HEAD's — a ref the push creates — is passed over
#      instead of standing for the merge base, and the record beside it narrows the push;
#   3. a push of deletions alone, which no record narrows, loses the merge base and reads nothing;
#   4. folded two at a time, the tips of refs that crossed merges lose the commit all of them hold,
#      in one record order and not another, and a message every ref has is read again and refused;
#   5. where the tips hold two best common ancestors, one is taken as all they hold — the walk reads
#      the other again, or the diff narrows past it — or both go to git where it takes one commit;
#   6. more records than one batch of arguments takes go to git in batches, each answering for
#      itself, and a floor one batch found is a commit another batch's refs lack;
#   7. tips that share no commit leave no floor, and the push fails without saying why.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/pre-push-fixture.sh"

[ -x "$REAL_COMMITLINT" ] ||
  { printf 'FAIL: %s is not installed — run pnpm install first\n' "$REAL_COMMITLINT" >&2; exit 1; }

new_two_tip_repo() { # [<newer subject>] — the older tip a catalog commit, the newer a users one, HEAD a document
  new_repo
  commit_change feature workers/catalog/src/x.ts
  older="$(git -C "$REPO" rev-parse HEAD)"
  commit_message "${1:-fix(users): probe the newer tip}" workers/users/src/u.ts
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

# main forks into B (a catalog commit on feature) and C (a message the repository rejects, on
# other). B is dated after C, so where git names one best common ancestor of the two it names B.
new_forked_repo() {
  GIT_COMMITTER_DATE=2000-01-01T00:00:00Z new_repo
  GIT_COMMITTER_DATE=2000-01-03T00:00:00Z commit_change feature workers/catalog/src/x.ts
  b="$(git -C "$REPO" rev-parse HEAD)"
  git -C "$REPO" checkout -q -B other main
  GIT_COMMITTER_DATE=2000-01-02T00:00:00Z commit_message 'fix: wip' workers/users/src/u.ts
  c="$(git -C "$REPO" rev-parse HEAD)"
}

merge_into() { # <branch> <start> <commit> — <branch>, reset to <start>, merges <commit>; prints the merge
  git -C "$REPO" checkout -q -B "$1" "$2"
  git -C "$REPO" merge -q --no-ff "$3" -m "Merge $3 into $1"
  git -C "$REPO" rev-parse HEAD
}

# A merges C into B and X merges B into C, so each holds both and neither holds the other: B and C
# are both best common ancestors of A and X. HEAD merges X into A and adds a document.
new_crossed_repo() {
  new_forked_repo
  a="$(merge_into feature "$b" "$c")"
  x="$(merge_into alternate "$c" "$b")"
  merge_into feature "$a" "$x" > /dev/null
  commit_message 'docs(repo): probe the crossed tips' docs/a.md
  head_sha="$(git -C "$REPO" rev-parse HEAD)"
}

expect_gated_from_c() { # <order> — B, which C lacks, is selected and read; C, which every ref holds, is not
  expect_status "$1" 0 "$STATUS"
  expect "$1" "packages: catalog |" "$OUT"
  expect "$1" "pnpm exec commitlint --to $b^!" "$RECORDED"
  refute "$1" "--to $c^!" "$RECORDED"
  ok "refs that crossed merges, records $1, are gated from the commit all of them hold"
}

records_to() { # <remote tip> <count> — that many records pushing HEAD to refs at one remote tip
  local n
  for ((n = 0; n < $2; n++)); do printf 'refs/heads/feature %s refs/heads/%s-%s %s\n' "$head_sha" "${1:0:7}" "$n" "$1"; done
}

expect_refused_newer() { # <order> — the newer tip's commit, which the older tips' refs lack, is read and refused
  expect_status "$1" 1 "$STATUS"
  expect "$1" "pre-push: commitlint rejected $(git -C "$REPO" rev-parse --short "$newer") fix: wip" "$OUT"
  refute "$1" "--filter" "$RECORDED"
  ok "one HEAD pushed to 5002 refs, $1, reads the commit only the older tips lack"
}

# 1. One HEAD pushed to two refs whose remote tips differ: `git push origin feature feature:backup`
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

# 2. A push that creates a ref beside one the remote has: `git push origin feature feature:copy`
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

# 3. A push of deletions alone (`git push origin :old`) carries no content, so no record narrows
#    and the branch is gated from the merge base, as on a run with no record at all.
new_repo
commit_change feature workers/catalog/src/x.ts
head_sha="$(git -C "$REPO" rev-parse HEAD)"
run_gate <<< "(delete) $ZERO refs/heads/old $head_sha"
expect_status "deletions alone" 0 "$STATUS"
expect "deletions alone" "packages: catalog |" "$OUT"
expect "deletions alone" "pnpm exec commitlint --to $head_sha^!" "$RECORDED"
ok "a push of deletions alone is gated from the merge base"

# 4. One HEAD pushed to refs at A, X and C, of which C is what all three hold. Folded two at a
#    time, A and X gave B, and B and C gave main: C's rejected message, which every ref has, was
#    read and refused, though only when C's record came last. Over the whole set the answer is C
#    in any order, so B, which C lacks, is selected and read, and C is not.
new_crossed_repo
run_gate < <(printf '%s\n' "refs/heads/feature $head_sha refs/heads/first $a" \
                           "refs/heads/feature $head_sha refs/heads/second $x" \
                           "refs/heads/feature $head_sha refs/heads/oldest $c")
expect_gated_from_c "A, X, C"

new_crossed_repo
run_gate < <(printf '%s\n' "refs/heads/feature $head_sha refs/heads/oldest $c" \
                           "refs/heads/feature $head_sha refs/heads/first $a" \
                           "refs/heads/feature $head_sha refs/heads/second $x")
expect_gated_from_c "C, A, X"

# 5. The same push without C's ref: A and X hold B and C, two best common ancestors with no one
#    commit above both. The walk excludes both — a commit both refs hold is reachable from one of
#    them — so neither message is read; the diff takes one base, and with no one commit to take it
#    takes the merge base, selecting both packages rather than missing one, and never hands git the
#    two where it takes one commit.
new_crossed_repo
run_gate < <(printf '%s\n' "refs/heads/feature $head_sha refs/heads/first $a" \
                           "refs/heads/feature $head_sha refs/heads/second $x")
expect_status "two best common ancestors" 0 "$STATUS"
expect "two best common ancestors" "packages: catalog users |" "$OUT"
expect "two best common ancestors" "pnpm exec commitlint --to $a^!" "$RECORDED"
refute "two best common ancestors" "--to $b^!" "$RECORDED"
refute "two best common ancestors" "--to $c^!" "$RECORDED"
refute "two best common ancestors" "fatal:" "$OUT"
ok "tips with two best common ancestors exclude both from the walk and diff from the merge base"

# 6. One HEAD pushed to 5000 refs at the newer tip and 2 at the older, whose refs lack the newer
#    commit and its rejected message. The tips go to git in one call: split into batches as xargs
#    splits them (5000 arguments on macOS, 128 KiB on Linux), the newer tip came back as a floor
#    beside the older one, and with the older tips last its commit went unread. In either order
#    the commit is read and the push refused.
new_two_tip_repo 'fix: wip'
run_gate < <(records_to "$newer" 5000; records_to "$older" 2)
expect_refused_newer "older tips last"

new_two_tip_repo 'fix: wip'
run_gate < <(records_to "$older" 1; records_to "$newer" 5000; records_to "$older" 1)
expect_refused_newer "older tips spread"

# 7. Remote tips that share no commit: HEAD merged a history with a root of its own, and one ref is
#    on each root's line. There is no floor to gate from, so the push stops and says why.
new_repo
commit_change feature workers/catalog/src/x.ts
ours="$(git -C "$REPO" rev-parse HEAD)"
git -C "$REPO" checkout -q --orphan unrelated
commit_message 'docs(repo): probe a second root' docs/b.md
theirs="$(git -C "$REPO" rev-parse HEAD)"
git -C "$REPO" checkout -q feature
git -C "$REPO" merge -q --allow-unrelated-histories "$theirs" -m "Merge $theirs into feature"
head_sha="$(git -C "$REPO" rev-parse HEAD)"
run_gate < <(printf '%s\n' "refs/heads/feature $head_sha refs/heads/feature $ours" \
                           "refs/heads/feature $head_sha refs/heads/unrelated $theirs")
expect_status "no common floor" 1 "$STATUS"
expect "no common floor" "pre-push: no common floor for the 2 remote tips" "$OUT"
refute "no common floor" "exec commitlint" "$RECORDED"
ok "remote tips that share no commit stop the push and say why"

finish
