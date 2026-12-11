# Standing owner decisions

Decisions with a date and, where one exists, the issue. Only decisions still in force and without
a natural home elsewhere are here; when one is implemented in the repository, its entry moves to
the document that owns the result. What needs the owner at all is decided by the escalation path
in `docs/agents/harness.md`.

## Product stance

- Animichi is a tool, not a platform: the owner rejected community and social features.
- 聖地巡礼 (seichijunrei) is the product's identity; "pilgrimage" is the translation, not the
  brand.
- Two layers: the route planner is the practical wedge; the photo overlay tool is the future,
  native-app layer. Separate the wedge from the dream; refuse scope creep.

## Delivery scope (2026-09-23)

- The dispatch source is GitHub issues. An empty Ready for Dev column is not a reason to stop; the
  owner's verbal go-ahead is the tick's Ready for Dev, and the coordinator adds each dispatched
  card to Project #3 and sets it In Dev.
- Do not build the S2–S7 product stories (the `iteration:2`–`iteration:7` labelled cards,
  #213–#291). Spec and epic cards belong to the planner. Spend, staging/production actions and
  secrets stay with the owner. Why: most of the backlog's product stories were written in June–July
  against an architecture that no longer exists; the owner wants the delivery pipeline and the
  repository's debt cleared first.

## Eval spend (2026-09-16)

Paid eval runs are allowed only when every hop of the run (the model under test, tool calls, the
judge) goes through opencode go ("可以，只要是 opencode go 的随便跑"). If any hop is fixed to
another paid API, do not run; report back (#1560).

## Delivery workflow redesign (2026-09-29)

The orchestration is being redesigned as a state-driven agentic workflow; the design is
`orchestration/docs/orchestration-system-design.html` in `lifeodyssey/zdev`
(`docs/agents/orchestration.md`). Decided so far:

- Card state has one authority, computed from facts; the coordinator is a short session that reads
  that table each time it is woken and follows it.
- The tracker moves from GitHub Issues and Project #3 to Linear. Until the migration lands, GitHub
  Issues stay the working tracker.
- `/to-tickets` stays automatic and sets each card's estimate when it creates the card. An estimate
  is not changed after the card is Ready; a scheduled retrospective compares estimates with the
  actual difficulty instead.
- Models: the coordinator, the upgrade seat for a blocked card, and the cross-lane code review run
  Opus 5.5 with Fable as advisor. Very complex cards will go to a Sonnet 5.5 writer; it is not in
  the launcher roster yet and the estimate threshold is still to be set. Card-level review stays
  off Claude models (2026-09-24 decision stands); a card written by Opus or Sonnet is reviewed by
  GLM or DeepSeek.
- Cross-lane code review runs every 12 hours over every in-flight lane's diff. A finding inside one
  lane goes back to that lane; a finding spanning lanes becomes a new issue blocked by those cards
  and is handled after they merge.

## Showcase-mode retirement (2026-10-03)

The owner retired showcase mode outright ("退役吧", #1975). No Worker, runtime config, build env,
test harness or deploy check reads a showcase flag anymore; the `showcase_denied` rejection went
with the gate (it was edge-local, so removing it is not a contract change). Staging keeps running
as it did — its gate was already open. Production's functional routes open at the next release
promotion, and that promotion's approval is the only gate left: once the production release is
approved, those routes are open. Production declares its Neon Auth branch, so a member can sign in.
Anonymous chat opens with it, at the existing 5 dollars a day and 20 messages a visitor (owner,
2026-11-25). Anonymous access keeps its own switch (`ANON_ACCESS_ENABLED`) and remains the lever for
anonymous abuse specifically; a whole-surface stop is covered through the Layer 1 Worker rollback in
`docs/ops/rate-limit-rollback.md`.

## Failure-alert drill (2026-09-16)

A deliberate unattended workflow failure in the real repository is allowed, to prove the alert
issue reaches a person (#1718), with three constraints: not `cd.yml` (a manual dispatch deploys)
and not a workflow that calls a model; use `verify-deploy-evidence` with a card
number that does not exist; run it only once the notification code is on `main`; close the issue
the drill opens.

## First production migration (2026-09-15)

The Prisma chain is the migration authority (`docs/DOCS_POLICY.md`). The first production migration
(#1637) stays a separate, human-gated step: staging CD is green at every merge, and the
production run is approved by the owner with the run number and the
artefact checked (`docs/agents/delivery-flow.md`).

## Agent API platform direction (2026-10-04)

After three verified research records (`docs/iterations/agent-platform-research-2026-10/`), the owner
approved the direction "one agent runtime, several surfaces, one contract" ("我感觉你的方案没啥问题")
with four decisions, and one constraint: "记得 staging 和 production 不太一样". The decisions:

1. Add a `service` principal kind; its first issuer is the Cloudflare Access service token.
2. The complete per-turn record (model, provider, per-call usage, tool calls and results, structured
   answer, status) is the single source of truth; the history read-back returns it.
3. Runs that need more than the 100-second turn budget continue in the background and are read as
   JSON by run id.
4. "No private back door" binds the web app; the agent's tools and `/v1` share one contract, and a
   contract-parity test keeps them aligned.

The spec is `docs/specs/2026-10-04-agent-api-platform-spec.md`. The earlier proposal that the agent
should call its own public capability API was withdrawn: no mature product does that.

Four consequences of decision 1 are written into the spec and wait for the owner's objection, not
for a new decision. Production has no Access application, so `service` exists in staging only;
giving production one would be a separate owner decision. The existing staging CI token stays a
door key only, because e2e, the smoke probe and the CD evidence recorder send it on every request;
`service` comes from a second Access service token that the edge accepts by Client ID. `service`
may run chat turns on staging, which adds `service` to `agent_admissions.payer` by a Prisma
migration. ADR 0006's staging row is
rewritten: the door stays Access and is not self-verified, and the edge verifies the Access
assertion only to derive `service`, because Cloudflare requires an origin to validate that JWT
before it trusts the claims.

## pi version line (2026-10-03 to 2026-11-20)

pi-agent-core 1.0 removed the harness that the agent tier is built on; its successor
`@earendil-works/pi-durable` calls itself experimental. The owner chose a time-boxed spike on
pi-durable before any migration ("能用pi的就用pi的"), and existing SDKs over hand-built pipelines
("能用现成sdk就用现成sdk"). On 2026-10-04 the owner asked for two things, without ordering them: an
issue to move to 0.99.2, the last line that still ships the harness (#1995, "0.99开个issue"), and a
separate spec for the move off the harness whose first ticket is the spike ("剩下的做一个spec吧，spec
第一张卡写spike"); that spec is `docs/specs/2026-10-04-pi-durable-migration-spec.md`. The author's
reading, not an owner statement, and open to the owner's objection: staying on the 0.99 line until
that spec lands is a migration in progress under the latest-dependencies rule in
`docs/agents/code-standards.md`, not a pin around it.

On 2026-11-18 the owner decided to start the pi-durable migration directly from 0.87.1, skipping
the 0.99.2 step (#1995). That replaces the 0.99.2 step of 2026-10-04, and with it the author's
reading above. The spike's record is `docs/iterations/pi-durable-spike-2026-10/README.md`.

On 2026-11-20, after that record, the owner decided:

1. Storage takes route (b′): a Neon backend for pi-durable's `Storage`, with our own wake.
2. Pi follows the minor that the `agents` package supports, not Pi's latest. On that date
   `agents` 0.33.0 declared its Pi peer dependencies as `~1.5.0`, while pi-durable 1.6.0 was
   already out. This replaces the migration spec's rule of following latest without pinning, and
   for the Pi packages it is an exception to the latest-dependencies rule in
   `docs/agents/code-standards.md`.
3. A deploy that moves to a new Pi minor is roll-forward only.
4. Usage that an interrupted model attempt has already reported is charged. On that date the
   agent tier runs 0.87.1, which records such an attempt as zero.
5. Sessions that staging stored in the 0.87.1 format are converted to the new format during the
   migration.

## Production waits; agents do not propose it (2026-08-15 to 2026-10-02)

No card goes to production for now: merged work stops in staging ("现在没有卡上生产，全部都是in
staging", 2026-10-02). Do not propose a production deploy ("你为啥老要部署生产", the same day).
Production work is collected under one tracking card and done last ("production的相关的东西等到最后再搞可以不，你可以搞一个track issue",
2026-08-15). On 2026-09-23 the owner had the step they would take by hand written on the
production release issue and the card under discussion closed ("你可以在production release的issue里留一下说我需要手动干嘛，然后把这个关了");
that was the handling of that one card, not a rule that every card is closed this way. The production approval itself is in `docs/agents/delivery-flow.md`.

## A production job that runs only the domain changes (2026-11-25)

The owner chose to add a production job that runs only the domain changes: a production path that
applies the prod topology alone. The design accepted with its pull request is
`docs/adr/0010-production-topology-without-promotion.md`.

## osv: the unfixed picomatch advisory (2026-11-18)

[`GHSA-fc5q-39xc-vjpf`](https://github.com/advisories/GHSA-fc5q-39xc-vjpf) (picomatch ReDoS through
repeated extglobs) lists every version through 4.0.7, the latest, as affected. No picomatch issue
tracked it on that date. No upgrade clears it, and the osv lane failed on `main` and on every pull
request. The owner chose an ignore with an expiry date over waiting for upstream. It first went
into `infra/database-access/osv-scanner.toml`, beside the lockfile osv flagged then. There picomatch
arrives through Pulumi's package installer (`@pulumi/pulumi` → `@npmcli/arborist` →
`@npmcli/run-script` → `node-gyp` → `tinyglobby`). node-gyp 12.4.0, the only tinyglobby caller,
passes it two fixed patterns without extglobs (`build/*.sln`, `build/*.mk`, `lib/build.js:87,90`).

The same day the lane moved to osv-scanner v2.7.1, which reads the root `pnpm-lock.yaml` whole
(the earlier scanner read 15 of its packages), and it flagged picomatch 2.3.2, 4.0.5 and 4.0.7
there. The owner extended the decision to that lockfile: `osv-scanner.toml` at the repository root,
the same advisory and expiry. In the root lockfile picomatch comes in through build, test and
development tooling (vite, vitest, nitropack, Storybook, TanStack's build plugins, the Prisma CLI)
and through three runtime dependencies (`agents` in `workers/api`, `@tanstack/react-start` in
`apps/web`, `@prisma/orm-toolchain` in `workers/migrator`), but only by modules the bundles leave
out: no tracked source imports it, and neither the four Workers' bundles nor the web build contains
it, so it runs only in that tooling.
The patterns the repository passes that tooling are committed literals, and their one extglob
(Storybook's stories glob) is not repeated.

Both ignores expire on 2026-12-18. Remove them when picomatch ships a fix. Extending them past that
date is the owner's decision again (the exception rules in `docs/agents/code-standards.md`).

Both ignores were removed on 2026-12-02, before that date. The osv run of that day reported each of
them unused ("has unused ignores: GHSA-fc5q-39xc-vjpf", for the root config and the
`infra/database-access` one alike) and listed no picomatch finding in either lockfile: the scanner no
longer matches the advisory to the picomatch versions these lockfiles carry. Neither config held
anything else, so both files went with them. If osv flags picomatch again, this decision is where to
start.

## Review round cap: eight, one pipeline for both projects (owner, 2026-12-05)

A card gets at most eight review rounds; if round eight still fails, the evidence goes back to
the owner. This repository and zdev run one pipeline and one set of rules. This replaced the
September limit of three (history in `docs/agents/delivery-flow.md`).

## Catalog worker coverage expanded to all source files (2026-11-20)

`workers/catalog/vitest.config.ts` previously excluded six directories (`src/ingest`, `src/enrich`,
`src/publish`, `src/media`, `src/import`, `src/scheduled`) from worker coverage instrumentation,
even though most of the worker test suite already exercises those directories directly. On
2026-11-20 the owner approved removing that exclusion so Istanbul instruments all of `src/**/*.ts`
and re-baselining the global floor to the full-source measured percentages (91/89/90/85 for
lines/functions/statements/branches, floored from 91.52%/89.55%/90.34%/85.24%), rather than
comparing the expanded scope against the narrower 94/95/92/78 floor (some files in `src/media` and
`src/ingest` are exercised only by the Docker integration suite, so per-directory globs for those
six directories were omitted). To keep the ratchet intact on the previously instrumented scope
(root `src/*.ts` plus `adapters`, `application`, `db`, and `domain`), a single-key glob threshold
(`src/{*.ts,{adapters,application,db,domain}/**/*.ts}`) holds that subset at its measured floor
(98/99/97/92, above the prior 94/95/92/78 floor). Both tiers remain ratchet-up only.
