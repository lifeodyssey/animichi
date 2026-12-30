---
root: false
targets:
  - "*"
globs:
  - ".github/workflows/**"
  - ".github/actions/**"
  - ".github/test/**"
  - ".github/lib/**"
  - ".github/scripts/**"
  - "test/repo-config/**"
---
# GitHub Actions authoring rules

The entry workflows are `pr-verification.yml` (`pull_request` + `merge_group` + `push: main`),
`release-build.yml` (push to `main`), `cd.yml` (artifact-ID dispatch from `main`),
`production-topology.yml` (the owner's artifact-ID dispatch from `main` that previews and applies the
prod topology alone, ADR 0010), `egress-deploy.yml` (push to `main` that changes the Fly egress service,
approved by the owner, ADR 0011) and
`verify-deploy-evidence.yml` (dispatch whose judging job only reads the deploy evidence, #1695). Share
genuinely identical step sequences with native composites backed by official actions. `.github/actions/setup-workspace/action.yml`
owns Node/pnpm/cache/frozen install for six PR jobs; checkout and lane-specific tools stay in callers.
The plan reads manifests without installing or caching. Route action changes alongside workflow changes.
Use GitHub's `$/` self-repository reference for committed local actions, resolved from the workflow
revision rather than mutable checkout state.

- **Use a reusable workflow for a coherent shared job graph**, with evidence for unchanged required
  contexts, outputs, event routing and permissions. Do not wrap every official action or add flags
  that make one composite run unrelated lanes. Deployment extraction also needs caller/callee OIDC
  claims and concurrency proof; this setup extraction changes neither CD identities nor locks.
- **`pr-verification.yml` is lanes behind two required contexts.** `plan` selects the affected
  workspace packages with pnpm's dependent-closure filter. `affected` runs their package scripts;
  dedicated jobs own contracts, docs, browser, schema and commits. `security` and `aggregate`
  run `always()` and fail on failed or cancelled dependencies. Add new required lanes to their `needs`.
- **`push: main` is the merged-commit lane, and it is a selection, not the PR matrix** (#1715).
  `merge_group` never fires here (no merge queue), so without it nothing runs against the commit a
  squash merge produces. The ruleset's `strict_required_status_checks_policy` already makes a normal
  squash merge produce the tree its pull_request run gated — the branch must contain the current
  `main` tip — so this lane covers what can still diverge: owner-bypass merges and direct pushes,
  verdicts that change with time, and runs cut short. It therefore runs the whole-repository lanes
  (`contracts`, `docs`, the security jobs behind `Security`) *and* the lanes `plan` routes by the
  merged diff (`affected`, `e2e`, `db`) — `plan` computes that diff from
  `github.event.before..github.sha`. Only `commits` is gated off with
  `github.event_name != 'push'`, joined by `&&` to the draft gate every lane carries (open on `push`
  and `merge_group`, closed on a draft `pull_request`; `.github/test/pr-verification-draft.test.rb`
  pins it) — it has no subject on a merged commit (no PR title, a zero-commit range).
  `.github/test/merged-commit-lane.test.rb` pins the trigger and the selection,
  and its tables must cover every job so a new job cannot land there by default. A red merged commit
  is unattended, so it carries `alert-failure` like every other `push` workflow, gated to
  `github.event_name == 'push'`; a pending run the concurrency group supersedes alerts nothing, and
  nothing reverts `main` automatically. `release-build.yml` still builds and stages that red commit,
  so the production approver reads the alert or the CI run for the SHA before approving.
- **`release-build.yml` builds once; `cd.yml` selects an immutable artifact ID.** Each snapshot
  includes all deploy units. Trusted main controller code validates provenance, complete source
  closure, that a selected snapshot names no image identity and the migration ledger before
  mutations. One `stage` job holds
  the staging lock through foundation, migration, services, web, smoke and receipt. Production has
  its own approval and lock and promotes the same verified digest. `production-topology.yml` applies
  only the topology program under its own `production-topology` group and refuses while `cd.yml`'s
  production job is running; `cd.yml` does not check back (ADR 0010). Pending selections may be
  superseded; each main push dispatches `cd.yml` for its own snapshot, while production keeps its
  approval. No local or tag-triggered deploy path. The owner sees no need for a separate rollback
  mechanism (owner, 2026-09-05: no separate rollback mechanism is needed): going back is the manual
  dispatch of ADR 0007, which selects an older artifact and re-deploys it
  (`docs/adr/0007-selected-release-artifacts.md`), in any order, except for the database (owner, the
  same day: rollback is always possible except for SQL). Within one environment a deploy in progress
  finishes before the next one starts; staging and production hold independent locks, so the two can
  overlap (`docs/adr/0007-selected-release-artifacts.md`).
- **Build and deploy jobs use uncached native setup steps.** Their environment credentials follow
  artifact/config verification. The PR-only cached composite and its exact approved actionlint
  diagnostic exception must not expand to CD or the builder. New builder OIDC identities require
  exact platform allowlists before activation.
- **Tests follow the actual SUT and responsibility.** Workflow/action tests live in `.github/test/`;
  repository configuration tests live in `test/repo-config/`. Name each `*.test.rb` for its SUT and
  state that SUT in the opening sentence. Use Minitest directly. A test in `.github/test/` reads
  YAML only through `.github/test/repository-yaml.rb`, the one place there that calls Psych and
  the one statement of how a workflow's `on` key is read. Keep files ≤200 lines and assertions
  ≤10 lines, and avoid a custom assertion framework or generic workflow interpreter.
- **A check no job invokes is a check nothing runs.** `workflow-invocations.test.rb` requires a real
  interpreter invocation for every new Ruby test and every repository `*.test.sh`, verifies invoked
  paths exist, and rejects orphaned `.github/scripts` files. Pure release libraries live in
  `.github/lib/release/`; native entries import them and direct native tests exercise their behavior.
  Route scripts, libraries and tests alongside workflow changes. Add/remove checks and invocations together.
- **Pin third-party actions to full commit SHAs**, with version comments; pin Docker actions by
  digest. Full-strength zizmor owns action-pinning and permission audits. Its test retains the
  pedantic persona, scanner version and annotation settings. Local action manifests must exist.
  An annotated tag's ref object is the tag, not the commit: resolve the pin with
  `gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`, or zizmor's `ref-version-mismatch` fires.
- **Some failures surface only when GitHub compiles the workflow.** A reusable workflow's job
  cannot request more permissions than its caller grants (actionlint does not compare a called
  workflow's permissions with its caller's), and the `secrets` context is not allowed in a step or
  job `if:`. Nothing runs on a bare branch push here; a draft PR is what makes GitHub compile a
  structural workflow change. Diagnosis: `docs/agents/ci-and-github-mechanics.md`.
- **No failure suppression.** `workflow-execution.test.rb` rejects `continue-on-error` in workflows.
  Every runner job has a timeout. PR supersession cancels old PR runs; deployment queues do not.
- **Least privilege and environment-bound identity.** The workflow default is `contents: read`,
  widened per job. Jobs asking Pulumi Cloud for tokens declare an `environment`. No workflow or
  action reads a GitHub secret, including `secrets: inherit`; values come from Pulumi ESC under the
  job's OIDC identity. Guard every exported name because the ESC action only warns on missing values.
- **Validate actual consumers.** Run actionlint on workflows and zizmor with pedantic persona and
  strict collection on workflows/composite metadata. Run the native Ruby tests using the explicit
  commands in the `contracts` job and `pnpm run test:worker`; the API Worker's suite also reads deployment
  workflow behavior. Actionlint validates workflow syntax; it does not lint composite metadata as a
  standalone workflow. A real PR run verifies the required contexts after composition changes.
