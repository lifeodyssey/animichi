#!/usr/bin/env bash
# The pre-push gate (#1371). git names the changed files, `pnpm ls` names the
# project directories, and the routing table below names each project's
# buckets: pnpm's own `[<ref>]` selector answers nothing from a worktree nested
# inside the repo (pnpm/pnpm#12626). Table, buckets, whitelist, rationale:
# docs/ops/local-gates.md.
set -euo pipefail
unset "${!GIT_@}"
cd "$(git rev-parse --show-toplevel)"

# Root analyzer configs (`codecov.yml`, `.codacy.yml`, `.sonarcloud.properties`,
# `osv-scanner.toml`) name CI-side scanners with no local gate; `.gitleaks.toml`
# is the one whose scanner already ran on this change at pre-commit, which reads
# the staged diff;
# `Gemfile`, `Gemfile.lock` and `.ruby-version` pin the Ruby the `contracts` job
# runs, and `.github/test/workflow-ruby-toolchain.test.rb` there is their gate;
# `.nvmrc` is the repository's one Node version source (#716) and
# `test/repo-config/node-version-source.test.rb` is its reader, the same
# single-root-pin shape, so it needs no package gate of its own;
# the two root env SHEETS (`.env.example`, `.env.test.example`) are operator
# documentation: the root-allowlist check owns their top-level ENTRY, not their
# contents, and a credential pasted into one is caught by the pre-commit secret
# scan, which reads the staged diff and does not route (#1813);
# `supabase/` is the archived historical migration dir (#1000), not a live surface;
# `recovery/` is the archived forensic snapshot of 2026-08, likewise not live code.
# The no-package, no-bucket exemption those two entries give covers a directory's
# non-README files: a path ending in `README.md` under either one is still owned
# per file by the docs bucket (`README_DOC` below), so a push confined to such a
# README passes through the docs checks rather than through no bucket at all.
NO_PACKAGE='^(docs/|\.claude/|\.agents/|\.rulesync/|rulesync\.jsonc$|\.semgrep|codecov\.yml$|\.codacy\.yml$|\.sonarcloud\.properties$|osv-scanner\.toml$|\.gitleaks\.toml$|supabase/|recovery/|\.pre-commit-config\.yaml$|commitlint\.config\.js$|Makefile$|\.gitignore$|Gemfile$|Gemfile\.lock$|\.ruby-version$|\.nvmrc$|\.env\.example$|\.env\.test\.example$|[^/]+\.md$)'
ROOT_MANIFEST='^(pnpm-lock\.yaml|package\.json|pnpm-workspace\.yaml|\.npmrc)$'
# The contracts bucket (#1883): the three families CI's `contracts` job owns and
# no workspace package does — `.github/**` is what every `.github/test/*.test.rb`
# reads, `test/repo-config/**` is the contracts' own home, and `scripts/**` holds
# the two Orca runners that job runs, `delivery-test-naming.test.rb`'s four
# delivery homes and `pre-push-routing.test.rb`'s subject. The job's own registry
# is what runs: `repository-contracts.sh` reads it out of `pr-verification.yml`,
# so CI and this hook read one list rather than two that have to agree.
CONTRACTS='^(\.github/|scripts/|test/repo-config/)'
# The spec-reference gate reads these three files, so a change to them has to
# run the docs bucket even though `scripts/**` selects no package.
SPEC_REFERENCES='^scripts/local-gates/(check-spec-references(\.test)?\.sh|spec-reference-exceptions\.txt)$'
# An agent-context document is a documentation change wherever it lives; the
# nested ones a workspace package owns are covered, `migrations/AGENTS.md` is not.
AGENT_CONTEXT='^(.*/)?(AGENTS|CLAUDE|CONTEXT)\.md$'
# A README is a documentation change at any depth — the scope #2161 gave
# check-agents-refs.sh — so it counts toward the docs tally. The match is that
# gate's `*README.md` pathspec: any tracked path ending in `README.md`. A
# localized `README.ja.md` does not end in `README.md`, so it is not one — a
# root one reaches the tally through the `[^/]+\.md$` arm, a nested one through
# its package. Like AGENT_CONTEXT, README_DOC is added to `covered` below: the
# four documentation checks own a README wherever it lives — check-agents-refs.sh
# reads every tracked one, and CI's `docs` job runs them — so an unowned one
# (`nowhere/thing/README.md` — a directory no package, bucket or whitelist entry
# owns) is a covered change rather than a push that prints docs=1 and still
# fails closed. The ownership is the README's alone: a
# file beside it that is not one still fails closed. The dated-history READMEs
# that gate skips (`docs/archive/`, a dated `docs/iterations/` directory) sit
# under `docs/`, which this bucket already selects, so their exclusion is the
# checker's job.
README_DOC='README\.md$'
# The routing table: one row per workspace package, `<directory> <bucket>...`.
# `package` runs the package's own four scripts. A
# workspace package with no row stops the push here — a package that leaves the
# table stops being gated while everything else stays green (#1687), so the
# table's domain is pinned against `pnpm-workspace.yaml` by
# `test/repo-config/pre-push-routing.test.rb`. Bucket rationale:
# docs/ops/local-gates.md.
ROUTES='
apps/anitabi-egress package
apps/web package
e2e package
infra package
packages/agent package
packages/contract package
packages/db-schema package
packages/eval package
packages/pi-session-neon package
packages/prisma-geography package
packages/test-postgres package
workers/api package
workers/catalog package
workers/migrator package
workers/users package
'
ZERO=0000000000000000000000000000000000000000

# The buckets a package directory's row names; empty when it has no row.
route_for() { awk -v dir="$1" '$1 == dir { sub(/^[^ ]+ +/, ""); print; exit }' <<<"$ROUTES"; }
# Whether a row's bucket list names a bucket exactly.
has_bucket() { case " $1 " in *" $2 "*) return 0 ;; *) return 1 ;; esac; }

# What is gated is HEAD's diff, and the pushed refs are read to prove that is
# the right thing to gate. git feeds the hook one
# `<local ref> <local sha> <remote ref> <remote sha>` record per ref; pre-commit's
# wrapper eats that stdin and re-exports the first pushable one as
# PRE_COMMIT_{TO,FROM}_REF, so read stdin when there is any and fall back to the
# variables (`[ -t 0 ]` keeps a by-hand terminal run from blocking on a read that
# never arrives). Pushing a ref that is not HEAD is refused rather than gated:
# the paths would come from that ref while `pnpm ls` and every package script ran
# against the checked-out tree, so a broken change could pass on someone else's
# green. This repository is one worktree per card, so the rule costs nothing.
head_sha="$(git rev-parse HEAD)"
base="$(git merge-base origin/main HEAD)"
tips=()
records=""
[ -t 0 ] || records="$(cat)"
[ -n "$records" ] || records="PRE_COMMIT_TO_REF ${PRE_COMMIT_TO_REF:-$head_sha} _ ${PRE_COMMIT_FROM_REF:-$ZERO}"
while read -r local_ref local_sha _ remote_sha; do
  { [ -n "$local_sha" ] && [ "$local_sha" != "$ZERO" ]; } || continue  # a deletion pushes no content
  [ "$local_sha" = "$head_sha" ] || { printf 'pre-push: refs must be pushed from their own worktree (HEAD is %s, pushing %s@%s)\n' "$head_sha" "$local_ref" "$local_sha" >&2; exit 1; }
  # A remote sha in this history is what the remote already has of the ref; one
  # outside it (a first push's zero) holds nothing of HEAD's, and the merge base
  # stands in for it.
  seen="$base"
  ! git merge-base --is-ancestor "${remote_sha:-$ZERO}" HEAD 2>/dev/null || seen="$remote_sha"
  tips+=("$seen")
done <<<"$records"
# A push that carries HEAD to several refs is new to the remote wherever any one
# of them lacks a commit, so it is gated from what all of them hold: the best
# common ancestors of their tips, which on one line is the oldest tip.
# `git merge-base --octopus --all` finds them over the whole set, so the order of
# the records cannot change them — given the whole set in one call. Split into
# batches, as xargs splits a long list (5000 arguments on macOS, 128 KiB on
# Linux), each batch answers for itself, and a floor one batch finds can be a
# commit another batch's refs lack. So every tip is an argument of the one call,
# and tips that share no commit, or more than one command line holds, stop the
# push. Two at a time would lose a floor where refs crossed merges: two tips can
# hold two best common ancestors, git's plain answer names one, and the next step
# can fall past a commit every ref holds. A push of deletions alone has no tip,
# and the merge base stands in.
[ "${#tips[@]}" -gt 0 ] || tips=("$base")
floors="$(git merge-base --octopus --all "${tips[@]}")" ||
  { printf 'pre-push: no common floor for the %s remote tips (they share no commit, or exceed one command line)\n' "${#tips[@]}" >&2; exit 1; }
# One floor narrows the diff only when it already holds the merge base. One that
# does not is from before the main this branch merged: pre-commit's starting
# point for the first push of a branch that forked from an older main (the parent
# of its oldest commit no remote ref has), or the sha of a branch pushed before
# the merge. As the base it put main's own changes in the diff, and a lockfile
# main had changed selected every package. Those changes are not gated again:
# main's CI gated them, and the branch with the new main is the pull request's CI
# to check, which needs the branch up to date. What is gated is the branch's net
# change against the main it now contains, a file the merge's conflict resolution
# wrote included (替身 2026-12-04 代定). Several floors — refs that crossed merges
# — leave no one commit that every ref holds, so the merge base stays: the diff
# takes one base, and the widest the gate uses gates more rather than miss a
# package.
if [ "$(grep -c . <<<"$floors")" = 1 ] && git merge-base --is-ancestor "$base" "$floors"; then
  base="$floors"
fi

# A message CI's `commits` job rejects must not leave the laptop, so the message
# check runs here — before any package gate — over exactly the commits this push
# adds (#1467). That is not `$base..HEAD`: a branch that merged main reaches
# main's own squash commits through that range, and the merge button wrote those,
# not the branch — linting them refuses the repository's own history (#1804). So
# the walk is `HEAD ^<floors> ^origin/main`, with the merge base standing in for a
# first push's zero remote sha (there is no such object to exclude). It excludes
# every floor, since a commit all the pushed refs hold is reachable from one of
# them, and starts after the floors, not `$base`: the diff's base falls back to
# the merge base when a floor does not hold it, or when there are several, and
# would read again what the remote has. rev-list reads those revisions from its
# standard input, one per line as git gave the floors, so no command line limits
# them.
walk="$({ printf 'HEAD\n^origin/main\n'; awk '{ print "^" $0 }' <<<"$floors"; } | git rev-list --reverse --stdin)"

# One commit against the repository's own rules, read on its own: `^!` is that
# commit and not its parents, where `<sha>^..<sha>` would read the line a merge
# brought in — the very commits the walk exists to keep out (#1804). 1 is a
# rejection, reported here with the commit that carries it; anything else — an
# uninstalled workspace exits 254 — means commitlint never ran, and is passed
# straight up so the push fails closed with commitlint's own error and no
# attribution.
lint_commit() {
  local status=0
  pnpm exec commitlint --to "$1^!" || status=$?
  [ "$status" = 1 ] || return "$status"
  printf 'pre-push: commitlint rejected %s\n' "$(git log -1 --format='%h %s' "$1")" >&2
  return 1
}

# Every commit the push adds, oldest first. commitlint's history mode names no
# sha, so each commit is read on its own; a rejected message is reported and the
# walk continues, because a push deserves the whole list. An empty walk (the
# remote and origin/main already have HEAD) has nothing left to read and skips
# the check.
lint_pushed_commits() {
  [ -n "$walk" ] || return 0
  local sha status=0 rejected=0
  while read -r sha; do
    status=0
    lint_commit "$sha" || status=$?
    [ "$status" -le 1 ] || return "$status"
    [ "$status" = 0 ] || rejected=1
  done <<<"$walk"
  return "$rejected"
}
lint_pushed_commits || exit 1

changed="$(git diff --name-only --no-renames "$base"...HEAD)"
[ -n "$changed" ] || exit 0
# A path the diff deletes has nothing left to gate; what remains is gated by the
# surviving packages and the repo contracts, which already run.
deleted="$(git diff --name-only --diff-filter=D --no-renames "$base"...HEAD)"

deps=$(grep -cE "$ROOT_MANIFEST" <<<"$changed" || true)
projects="$(pnpm ls -r --depth -1 --json | jq -r --arg root "$PWD/" '
  .[] | select(.name != "animichi-cloudflare-worker")
      | "\(.path | ltrimstr($root))/ \(.name)"')"
# Selection by row: `package` runs the package's own scripts.
packages=""; covered="$NO_PACKAGE"
while read -r dir name; do
  [ -n "$dir" ] || continue  # an empty $projects still yields one blank line
  # pnpm prints the directory with a trailing slash; the table names it bare.
  buckets="$(route_for "${dir%/}")"
  [ -n "$buckets" ] || { printf 'pre-push: %s is a workspace package with no routing row\n' "${dir%/}" >&2; exit 1; }
  if grep -q "^$dir" <<<"$changed"; then
    covered="$covered|^$dir"
  fi
  if [ "$deps" != 0 ] || grep -q "^$dir" <<<"$changed"; then
    if has_bucket "$buckets" package; then packages="$packages $name"; fi
  fi
done <<<"$projects"
schema=$(grep -cE '^packages/db-schema/migrations/' <<<"$changed" || true)
docs=$(grep -cE "^(docs/|\.claude/|\.agents/|\.rulesync/|rulesync\.jsonc$|[^/]+\.md$)|$SPEC_REFERENCES|$AGENT_CONTEXT|$README_DOC" <<<"$changed" || true)
contracts=$(grep -cE "$CONTRACTS" <<<"$changed" || true)
printf 'pre-push: packages:%s | schema=%s deps=%s docs=%s contracts=%s\n' \
       "${packages:- (none)}" "$schema" "$deps" "$docs" "$contracts"

# Every surviving changed path must be owned by a selected package, a bucket
# that fired or the whitelist. Checked over the whole diff, so a mixed one
# cannot carry an unowned path through on the strength of its other half. A
# deleted path is covered by definition — `pnpm ls` answers from the surviving
# tree, so a deleted package could never cover its own deleted files (#1607) —
# and is waived here only: above, deletions still select packages and buckets.
[ "$deps" = 0 ] || covered="$covered|$ROOT_MANIFEST"
[ "$schema" = 0 ] || covered="$covered|^packages/db-schema/migrations/"
[ "$docs" = 0 ] || covered="$covered|$AGENT_CONTEXT|$README_DOC"
[ "$contracts" = 0 ] || covered="$covered|$CONTRACTS"
surviving="$changed"
[ -z "$deleted" ] || surviving="$(grep -vxF -f <(printf '%s\n' "$deleted") <<<"$changed" || true)"
loose="$(grep -vE "$covered" <<<"$surviving" || true)"
[ -z "$loose" ] || { printf 'pre-push: no gate covers:\n%s\n' "$loose" >&2; exit 1; }
# One invocation per script over the union of the selected packages' dependent
# closures (#1770): pnpm unions repeated --filter selectors and runs each
# selected package once in its topological order, so a dependent shared by two
# closures is gated once per push instead of once per selector, while
# --workspace-concurrency=1 still runs that whole union one package at a time.
filters=()
if [ -n "$packages" ]; then
  closure="..."; [ "$deps" = 0 ] || closure=""  # every package is already selected
  for name in $packages; do filters+=("--filter" "$closure$name"); done
  for script in lint typecheck test test:integration; do
    pnpm -r --workspace-concurrency=1 "${filters[@]}" run --if-present "$script"
  done
  # node prints 100.00 for a coverage report that measured nothing (#1766), so the
  # reports those scripts just wrote are read back over the same selection; a
  # package that runs no node coverage passes the check untouched.
  pnpm -r --workspace-concurrency=1 "${filters[@]}" exec ruby "$PWD/test/repo-config/check-coverage-report.rb"
fi
[ "$schema" = 0 ] || pnpm --filter @animichi/db-schema exec prisma migration check
[ "$docs" = 0 ] || python3 scripts/check-rulesync-drift.py
[ "$docs" = 0 ] || for c in agents-refs docs-paths root-allowlist spec-references; do bash "scripts/local-gates/check-$c.sh"; done
[ "$contracts" = 0 ] || bash scripts/local-gates/repository-contracts.sh
