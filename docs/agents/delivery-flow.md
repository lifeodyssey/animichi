# Delivery flow — ticket to PR to merge to deployed

The operating runbook is `docs/ops/orca-card-delivery.md`; the coordinator manual is
the `animichi-orca-orchestration` skill in `lifeodyssey/zdev` (`docs/agents/orchestration.md`); the merge rules are
`docs/ops/review-gate.md`. This file holds the owner decisions and the measured mechanics those
documents do not carry, in the order the flow runs. Owner-local hooks enforce the intake rules
below on the owner's machine; like the hookify rules `docs/agents/harness.md` names, they are
absent from a fresh clone and from CI and are never proof that a repository rule is enforced.

## Every new issue goes through `/to-tickets` (owner, 2026-09-23 and 2026-09-24)

An issue body carries `## What to build`, `## Acceptance criteria` and `## Blocked by`. Its
acceptance criteria are test-typed, the ways the change could fail are listed before its tests,
and its blockers are native GitHub `blocked_by` edges (`docs/agents/issue-tracker.md` has the API
call); a prose "Blocked by" line is not enough, because the pre-dispatch check reads the edges.
At the skill's step 4 ("Quiz the user") the advisor, the Fable seat, approves the breakdown; do
not quiz the owner ("拆分方案，你直接advisor fable决定就可以了", 2026-09-24). An incident issue (an
Orca or coordinator failure) uses the same template: the measure goes in `## What to build`, its
verification in `## Acceptance criteria`, then `## Blocked by`, with the problem, a safe reference
to the raw record and the root cause above them. The session transcript path and time are
machine-local and stay on the private tracker card, not in the public issue
(`docs/agents/infra-and-secrets.md`).

Every open pull request has a card, Dependabot's included. When zdev's takeover found seven open
PRs with none, the owner chose to card or close them, in the option that said "以后每个新的也要挂"
(2026-10-31): each new Dependabot PR gets a card when it opens (#2019 got one the same day).

## Before dispatching a card (2026-09-19: four dispatched, three stale)

1. `gh issue view <n> --json body -q .body` and read the whole body, then the native dependency
   edges (`issue_dependencies_summary.blocked_by`). A "Blocked by" line sat at the end of one body
   and a truncated read cut it off.
2. Check whether the card's artefacts are already on `origin/main`: `git grep` a symbol or file it
   would introduce. Two of the four cards had been delivered by other PRs.
3. Every blocker is closed.

The lanes recognised the stale premises themselves and refused to redo the work; that was luck,
not process.

A card that starts with a measurement phase is amended with that phase's findings before code
starts (2026-11-24). The decisions go on the card itself, not only into a comment: the order of
the work, the shape of the gate, the target value and the acceptance wording. The next dispatch
reads the body (step 1 above).

## Issues split finely; PRs follow the e2e story (owner, 2026-09-15 to 2026-09-24)

Issues may be split finely with `/to-tickets`, and that is welcome. PRs follow the e2e story:
deliver one end-to-end-verifiable story, including every ticket sliced out of it, in one PR,
done when the story's acceptance criteria pass. The body says which on one line: `E2E story:
<the story and the e2e artifact that proves it>`, or `Not one e2e story: <why>`. The second form
is allowed; the reason is what is required ("最好是e2e的，如果不是，要写理由，不是不允许",
2026-09-24), and a mechanism forcing a second merge is one such reason: CD applies Pulumi before
it publishes Workers, so a route cannot name a Worker the same run creates. The owner's earlier
words, in order: "我感觉你 pr 拆分的太小了，大的好几个 issue，能够 e2e 的，作为一个 pr" (2026-09-15);
"记得用 stack pr，还有我之前说的，多个 issue 是一个 story 的就放一个 pr" (2026-09-17);
"每个story完成验收就是一个PR，不然的话，我们CI每次都阻隔太久了" and "你可以详细拆分issue,但是尽量把一个e2e的story写成一个pr"
(2026-09-23). Why: every PR pays a full CI gate, and the ruleset is squash + linear history +
strict up-to-date, so every merge puts every other open PR BEHIND and reruns its CI (O(n²)):
hot-file PRs measured 150–200 minutes each, one PR merged `main` five times, and fine-grained PR
splitting kept the pipeline blocked. CI must be entirely green for a merge: an e2e that cannot
run, or that fails for a reason outside the code (data, a credential), is reported in the body as
it happened, with the reason, and it holds the merge — an e2e that cannot run is itself the
reason the merge waits ("跑不了的 e2e 肯定要挡着合并啊…ci 一定要全绿了才能合并", owner, 2026-11-02, reversing
the controller's October 2026 practice that had let such a merge through).

- One brief, one branch, one PR whose body closes each ticket. GitHub's `Closes #a, #b, #c`
  closes only the first number; repeat the keyword before each one.
- Updating a branch is a merge: `git merge origin/main` + a normal push, or `gh pr update-branch`
  (ADR 0009, 2026-10-09) — never a rebase, never a force-push. A story that depends on another
  story's in-flight branch waits for that story's PR to land on `main`, then takes the same merge
  against the fresh head; stacked PRs are retired (owner, 2026-10-09, ADR 0009). Every merge
  keeps every other open PR a plain update away from current.
- A PR into an integration branch is retired the same way (ADR 0009). The `/to-tickets` skill's
  integration branch for a wide refactor does not apply here: a story whose parts cannot each be
  green is one PR into `main`. On 2026-11-22 the Prisma rc.24 upgrade went through an integration
  branch (#2091 into it, #2092 from it into `main`), each PR paying a full CI gate.
- Never chain a rebase and a dispatch in one command. A rebase that stopped on a conflict still let
  the dispatch fire, and the reviewer received a tree with 21 conflicted files. Require
  `git status --porcelain` empty and `git rebase --show-current-patch` silent first; a conflicted
  restack goes to the writer, hunk by hunk. (Superseded as a step 2026-10-09, ADR 0009: the
  branch update is a merge now. The guard is this incident's own lesson and stands: no chained
  update-and-dispatch, `git status --porcelain` empty before a dispatch.)

## Review before the PR opens (owner, 2026-09-24)

GLM and DeepSeek review each other's work; kimi reviews a candidate that both of them wrote;
GLM or DeepSeek reviews a candidate kimi wrote; no Claude model reviews a card (owner, 2026-09-24;
cross-lane review is separate, see `docs/agents/owner-decisions.md`).
A PR opens only after a review seat on a model different from every model that wrote the
candidate has approved its head, and the body carries `Review: APPROVE at <sha>`.

An update by merge changes the head, so the line must name the new head (2026-11-23). Confirm that
the PR's diff against `main` has the same patch-id as the reviewed one
(`git diff <merge-base> <reviewed> | git patch-id --stable` against
`git diff origin/main HEAD | git patch-id --stable`), and that every binary file in it has the
same blob (`git rev-parse <reviewed>:<path>` against `git rev-parse HEAD:<path>`). The review
seat then re-approves the merge head; nobody but the seat writes the line's SHA. When `main` has
moved before the review, merge it in first.

## Four kinds of card the owner reviews before merge (owner, 2026-10-09)

"就这么几类卡需要我来 review：一个是 UI 的卡，一个是涉及到改数据库的卡，一个是有一些异步或者时间序列操作的卡，然后还有一个是涉及到 secret 和 environment variable 的卡."
Other PRs merge without the owner's approval. The review seat recognises the four kinds and posts
an owner review packet on the PR: one Markdown comment with mermaid diagrams, tables and how to
verify ("能不能不要 HTML，就 Markdown 嘛"). A UI card's screenshots are not in it: they reach the owner
as files, and the PR body records the owner's acceptance (`docs/agents/frontend.md`, 2026-12-03).
That acceptance covers the version the owner looked at: a later change to the visible UI voids
it, and the screenshots go back to the owner (owner, 2026-12-03, in `docs/agents/frontend.md`).
This is a merge-time
acceptance requirement, separate from the escalation categories in `docs/agents/harness.md`: the
five "must wait" categories govern who decides while work is in flight, while these four kinds
gate the merge itself. A UI, database, async/time-series or secrets card does not merge until the
owner accepts it, regardless of which escalation category it fell into. zdev's controller releases
such a merge only on an `owner-accepted` label the owner adds by hand; that label is the
controller's practice, not the owner's words, and whether it is the only form the owner's
acceptance can take is still open. The terms are defined in zdev's `GLOSSARY.md` (四类卡, owner
review 包, owner-accepted); the visible-UI rules are in `docs/agents/frontend.md`.

## Review rounds: what does and does not consume one (owner, 2026-09-18; cap raised 2026-12-05)

The cap is eight rounds per card, in this repository and in zdev, which run one pipeline (owner,
2026-12-05). This repository states it in `docs/agents/tool-routing.md` and
`docs/ops/orca-card-delivery.md`, and zdev states it in its own decision records. If round eight
still fails, the card goes to the owner with the must-fix list and the evidence. Opening a PR
does not reset the count. The owner's refinement from 2026-09-18,
the list of post-PR changes that do not spend a round, is in `docs/ops/orca-card-delivery.md` and
is unchanged. The push gates and CI cover those, and the last APPROVE stands for the head they
produce; any other post-PR change needs a fresh review within the budget. Round-one briefs ask
the reviewer to sweep a whole class of problem in one pass.

History, superseded by the 2026-12-05 decision. On 2026-09-18 the owner set the cap at three
("我们的 implement->Review 最多三轮，pr comment 只 fix 不 review."). Why: rounds four and up on
2026-09-17 (one card reached round eleven) found wording ("here", "this file", a commit-body
sentence) that the gates already covered; the seat's value was judged to be in the first three
rounds. Under that cap a failed round three went to the owner, and a fourth round existed only
when the owner granted it for that card ("1915特批第四轮", 2026-09-24); it covered only the items
named for it: the round the owner granted for one card fixed three listed items, re-checked only those
and declined the rest as outside the round (2026-10-09, the controller's practice under the
owner's grant). Findings that arrived after round three were fixed only when they were major or
security-related ("第三轮之后还有新的发现，只修复major和与security相关的", 2026-09-19), which was
part of the three-round policy. The eight-round cap replaced these three-round rules; what
happens after round eight is the owner's decision, taken for that card.

## PR mechanics measured on this repository

- Thread replies: reply inside the thread before resolving: "Fixed in <sha>" plus the mechanism,
  or the reason for declining, or "identified, owned by #<n>" for a follow-up card
  (`docs/ops/orca-card-delivery.md` states the policy). The GraphQL pair is
  `addPullRequestReviewThreadReply` then `resolveReviewThread`, in that order, per thread. After a
  batch, read back `comments.nodes[].author.login` and `isResolved`: a script that swallowed
  GraphQL errors once logged "replied+resolved" for a thread it had silently resolved and another
  it had not touched (2026-09-08).
- A bot comment can carry several findings under severity badges; read past the first one, and
  verify each finding independently before acting on it or dismissing it.
- Poll threads before dispatching a CodeQL rerun; otherwise the loop reruns CodeQL against
  unhandled threads. Only a `neutral` CodeQL conclusion needs the rerun.
- The merge hook named in Checks before a PR merges below matches a merge-shaped string
  anywhere in a command. The merge command is its own literal line, with no variables, and
  a heredoc that quotes one is written with a file tool instead.
- Generating text that contains backticks: a quoted heredoc (`<<'EOF'`) or a Python string. An
  unquoted heredoc executed the backticks as commands and pasted source into three PR comments
  (2026-09-06). `cat` the script before running it.
- commitlint: a body line of the form `word: value` turns the rest into a footer, and footer lines
  are capped at 100 characters; a wide markdown table in a commit body failed `CI / commits`
  twice.
- With several PRs open, merge the most-refreshed one first (the one repeatedly updated to `main`);
  every merge re-queues the rest.
- A pile of open PRs is a process fault, not a concurrency limit: clear what can merge before
  opening more ("放这么多出来是我们的流程有问题，pr没有及时去清理 而不是并发数量的问题",
  2026-08-06). A PR that meets the merge conditions (`docs/ops/review-gate.md`) is merged, not watched
  ("这五个我看着好像全绿了？你在盯什么？", 2026-09-19).

## Checks before a PR merges (single source)

The **single source** for merge quality is `docs/ops/review-gate.md`: the native
`required_review_thread_resolution` (line-level threads must be resolved before a merge) plus the
two required checks `PR Verification`/`Security` plus the global hook
`~/.claude/hooks/check-pr-comments.sh` (before `gh pr merge` it enforces the two-way comment
discipline: threads at zero + each qodo/Sonar top-level finding acknowledged by a human; it also
rejects the jump-ahead merge made before the bots have spoken). Retired since 2026-08-31: the
Review Gate aggregate status, the LLM trusted-review seat and the verdict/marker artifacts — they
coupled every merge to a shared model quota; when the quota emptied, every PR went red at once
with no local way out. Review discipline (Standards∥Spec, mutation red-green proof, fresh-head)
stays as a process requirement of `docs/workflow.md` stage 5 and is no longer a merge-blocking
status.

## Merged is not deployed; deployed is not serving (2026-08-25, three times in one day)

1. Tests green ≠ artefact runs: a Worker that answered 500 on every request passed unit,
   integration, typecheck, lint and coverage; nothing had started the build output.
2. Merged ≠ deployed: "CD has started" while a stage job had failed and staging was down for an
   hour; the PR page showed nothing.
3. CD green ≠ something deployed: a run with zero artefacts and every stage skipped is the same
   green as a run that deployed five units.

After a merge, check three things: the CD run's `conclusion`, its artefact count
(`gh api …/runs/<id>/artifacts`), and whether the `stage` job ran or was skipped
(`…/runs/<id>/jobs`). A fix is live only when the origin answers (`curl` status and a content
marker); write that into the AC and say "not inferred from the CD colour". Report "unverified"
rather than "should be fine". `wrangler deploy` returns before the new version serves: a
`/migrate` call three seconds after the migrator deploy once hit the old bundle and reported
success with an unchanged head (#1332), so the migration step now polls the migrator's schema
identity before it posts and re-polls on a 409 (`scripts/delivery/migrate-through-worker.sh`).

A check that fails on `main` after a merge (the release snapshot, the staging deploy) becomes a new
card at the highest priority; the merged PR is not reopened. A failure the pre-commit hooks could have
caught should never get that far: "我们的 pre-commit 钩子就应该把这个东西所有都被发现，除非真的是说是因为环境不同"
(owner, 2026-10-09). zdev's post-merge watch opens that card for the cards it drives (its
owner-notification document describes the watch).

## The production approval (owner, 2026-09-23)

A pending production approval is left alone; do not propose rejecting it. The 2026-09-01 rule ("a
waiting approval blocks staging") came from a single CD-wide concurrency group; `cd.yml` now uses
`cd-staging` and `cd-production` groups, and staging deployed normally while a production run
waited for two weeks. Residual: a waiting job still holds its own group, so the next production
job queues behind it; when approving the first production migration, check the run number and
artefact so an old snapshot is not the one approved. Judging "does it block the queue" starts with
the current `concurrency` blocks in `cd.yml` and `gh run list --workflow cd.yml`. When CD reaches
the production gate, say so loudly with the run URL: the owner asked for the highlight after
approving unprompted on 2026-06-30 (`docs/ops/deployment.md` describes the gate).

## The production topology prompt (ADR 0010)

There is a second production prompt, "Production topology / apply", from `production-topology.yml`.
Only the owner dispatches that workflow; agents never dispatch a production workflow. It holds its
own group and refuses while a `CD / production` job is running (`in_progress`, `queued` or
`requested`). A promotion waiting at its prompt or pending behind the group does not stop it, so the
pending production approval is still left alone, as the section above says. Nothing stops a full
promotion during a topology run, so a `CD / production` is not approved while one is in progress.
This is the design `docs/adr/0010-production-topology-without-promotion.md` records, accepted with
its pull request.

A third prompt, "Egress / deploy", comes from `egress-deploy.yml` after a merge that changes the Fly
egress service (ADR 0011). Approving it deploys that service alone.

## The private catalog prompt (ADR 0015)

Only the owner dispatches `catalog-prod-deploy.yml` on main. **Catalog production / deploy** applies
shared database access, deploys the migrator, runs migrations and deploys the private catalog for
first fill. Complete **Production topology / apply** for the buckets first. Never approve
**CD / production** during the catalog run or approve the catalog run during a full promotion.
The separate concurrency groups cannot enforce this in both directions. Record the selected
snapshot and staging receipt IDs and check the catalog receipt before observing the three batches.
See [the runbook](../ops/deployment.md#catalog-only-production-deployment).

## Workflow incidents are issues, not PRs (owner, 2026-09-16)

"这种和工作流本身有关的，不需要提 pr，只需要提 issue，记录问题本身和解决方案". An Orca or coordinator
incident is opened through `/to-tickets` like any issue (the template is in the first section);
the raw record is the session transcript, and coordinator logs are corroboration. Bulk reading
goes to a sub-agent (sonnet for research, fable for synthesis); scan for secrets before posting
(`docs/agents/infra-and-secrets.md`).

## Deferred, deleted or skipped work becomes a card (owner, 2026-08-24 to 2026-10-15)

Whatever a decision defers, deletes or skips is recorded as a tech-debt or enhancement card; a
sentence in the chat is forgotten. A card for a skipped review names the PR. The owner's words, in order: "加快进度
不review，快速上线 记tech debt issue" and "你记得写一个issue，就是哪个pr没做好review" (2026-08-24,
when #1195 merged without its independent review and #1198 named it); "3.删了吧，记一个tech debt
issue" (2026-09-13); "qa记得记todo/enhance" (2026-10-09); "并且记一个ehance issue" (2026-10-15).
A review thread answered "identified, owned by #<n>" is the same rule at thread scale.

## Dispatching sub-agents (2026-09-19)

Seven forks were given one shared output directory; three of them re-read the dispatcher's plan
as their own task, redid all 157 cards and overwrote their siblings' verdicts. A fork inherits the
full context, plan included. Every fork gets a private output path and a prompt that names the
sibling roles and says what is not its job. Also: `a && b && c` stops silently at the first
non-zero exit, and `grep` with no match is non-zero, so a "not found" conclusion is rerun on its own
before it is reported.

A brief states the constraint, not a solution (2026-11-23). One brief said to move an inline copy
into a small module that imports no Pulumi, and the writer did exactly that: a third copy that
nothing required. The constraint was that CD applies the two Pulumi programs from a sealed tree
that carries `infra/` alone, which still let one program import the other's copy. The independent
review read the deploy scripts rather than the brief, and caught it (#2098).
