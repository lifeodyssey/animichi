# Deployment

This is the canonical deployment runbook for the current runtime.
The old root `DEPLOYMENT.md` compatibility pointer was removed in iter6 A6 (#640); this file is the only deployment runbook.

This file covers non-secret runtime config. For what each GitHub secret is, who consumes it,
and rotation impact, see [`secrets.md`](./secrets.md).

## Delivery architecture

The workflows divide delivery as follows.

- `pr-verification.yml` verifies pull requests and merge groups, and — on a `push` to `main` — the
  merged commit itself (#1715). A normal squash merge already produces the tree its pull-request run
  gated, because the ruleset requires the branch to contain the current `main` tip first; this lane
  covers what can still diverge — an owner-bypass merge, a direct push, a verdict that changes with
  time, a run cut short — so a squash result that goes red opens a failure alert (a run the
  concurrency group supersedes while pending is cancelled without one). **A red `main` is still
  deployed:** `release-build.yml` fires on the same push, builds that commit and dispatches `cd.yml`,
  which stages it and waits for the production approval — nothing in CD reads the CI run. Check the
  failure alert, or the CI run for that SHA, before approving production. A red main is fixed by a
  reviewed revert on `main` (see [After any recovery](#after-any-recovery)); nothing reverts it for you.
- `release-build.yml` builds a complete immutable snapshot on every main push and, once the upload
  has succeeded, dispatches `cd.yml` on `main` with that snapshot's own artifact ID.
- The main-only `cd.yml` controller deploys the selected existing artifact ID to staging, then
  promotes that same release after the actual production job's environment approval. A manual
  dispatch still selects any other eligible artifact, such as an older release or a re-deploy.
- The main-only `production-topology.yml`, which only the owner dispatches, applies one existing
  snapshot's topology program to the prod stack and nothing else, after its own production approval
  ([Production topology without a full promotion](#production-topology-without-a-full-promotion),
  [ADR 0010](../adr/0010-production-topology-without-promotion.md)).
- The owner can dispatch `catalog-prod-deploy.yml` on `main` for the
  [catalog first fill](#catalog-only-production-deployment) after staging and bucket creation
  ([ADR 0015](../adr/0015-catalog-only-production-deploy.md)).
- `egress-deploy.yml` deploys the Fly egress service after a merge that changes it and its own
  production approval ([`anitabi-egress.md`](./anitabi-egress.md),
  [ADR 0011](../adr/0011-egress-deployment.md)).

There is no tag-triggered or local deploy path. The protected branch still requires `PR Verification`
and `Security`, resolved review threads and the repository's review discipline.

### Native Agent release acceptance

The owner-approved 2026-09-10 delivery amendment separates complete code Stories from observations
that require a deployed native host. Storage #1541 and the atomic service cutover #1582 may merge
once their complete code/PR gates pass. [#1583](https://github.com/lifeodyssey/animichi/issues/1583)
preserves the original deployed duration, real-tool, recovery, APAC, resource/cost and applicable
native evaluation evidence. Missing evidence must block native production promotion; code merge
alone is not acceptance. Use main CD staging, the existing production approval and the same tested
artifact. The production dependency on this evidence is still an implementation requirement of
#1583, not a claim that today's workflow already enforces it. Revalidate affected evidence when the
artifact changes. [The canonical target](../specs/2026-09-09-agent-on-pi-harness-spec.md) owns the ACs.

### Affected-only PR CI

The affected set is pnpm's, not ours. `plan` runs
`pnpm ls -r --depth -1 --json --filter "...[<merge-base>]"`, which selects every workspace project
whose files changed plus every dependent of one, and subtracts the two projects that own a job of
their own or have nothing to run: the root project (no lint/typecheck/test scripts) and
`animichi-e2e` (its `test` is the browser suite). Every selected package
becomes one `affected` matrix leg running that package's own `lint`, `typecheck`, `test` and
`test:integration`. There is no component manifest and no second router: a package's lane is its
own `package.json`, which is also what `pre-push` runs.

The rest of the routing is `dorny/paths-filter`, in the same `plan` job: each filter selects a job,
or adds a package pnpm would not select. The filters and what each selects are listed once, in the
testing strategy's [Affected PR CI](../testing-strategy.md#affected-pr-ci).

The security jobs behind `Security` are never path-gated. `PR Verification` and `Security` each
aggregate their dependencies with `always()` and fail on any failed or cancelled one.

### Build once, select an immutable artifact

Each successful main push selects its own snapshot: the builder dispatches `CD` on `main` with the
artifact ID it just uploaded, so staging needs no manual action while production keeps its approval.
Manual dispatch remains for a different release.

A → B → C on main deploys each push's own snapshot; selecting B's artifact ID instead deploys B's
full snapshot, including A's catalog/schema/foundation prerequisites, and does not require C. The
trusted controller checks out its dispatch SHA. B's release SHA must be in that main history,
but it need not equal the controller SHA or the latest remote main commit.

GitHub's official artifact API and pinned `actions/download-artifact` validate the explicit ID,
repository, producer run and attempt, successful main-push builder workflow, expiry and digest.
Consumers re-resolve these properties before credentials, including after production approval.
The action downloads by ID/run/repository and treats a digest mismatch as an error. An unavailable
artifact causes refusal; the controller never rebuilds it or substitutes another release.

The immutable tar contains all five Worker deployments: web output/assets, catalog, users, api
and migrator bundles/configurations; the native Prisma contract and complete migration graph,
carried inside the migrator bundle by `workers/migrator/scripts/prepare-migrations.ts`; and all
tracked Pulumi sources with the generated pinned Neon SDK.
The controller validates the archive boundary, required components, file digests and exact migration
and infrastructure source closure. Wrangler's pinned native parser seals and verifies configurations.
Artifact files cannot replace controller scripts or actions, and publication runs with `--no-bundle`.

The Turnstile site key is public configuration, not a sealed value. The staging `database-access`
stack adopts the account's one widget (`animichi.com (Spin)`, #1676) through its
`<account_id>/<sitekey>` import identity, so that widget's site key is committed as a `RUNTIME_CONFIG`
field in `apps/web/wrangler.jsonc` and every artifact byte stays exactly as built. The committed value
cannot drift unless the widget itself is replaced, and the CI lanes keep their own always-passing
Turnstile test keys (`e2e/playwright.config.ts`, `apps/web/tests/native-server.ts`).

One `stage` job holds `cd-staging` from preflight through foundation, migration, Worker publication,
smoke and receipt. One `promote-production` job holds `cd-production` and owns `environment:
production`. Its approval does not hold staging's lock. Both set `cancel-in-progress: false`; GitHub
retains its native single pending selection, so a pending selection may be replaced — including by
the next push's own snapshot. Active chains finish coherently. There is no workflow-wide lock,
commit-order queue or `queue: max` exception. The topology-only production run holds its own
`production-topology` group instead of `cd-production`; it refuses while `cd.yml`'s production job
is running (`in_progress`, `queued` or `requested`), and a full promotion does not check for it in
return (ADR 0010).

What protects production is that job's own `production` environment approval, above. CD retires the
legacy migrator container application when
the selected snapshot carries the class-deletion contract, publishes only the selected migrator, waits for its
Prisma bundle identity, and runs native Prisma read-only preview. The topology apply,
DDL and service publication remain gated behind that preview, and in staging so does the
database-access apply. Production applies database access first, before it publishes the migrator
([First production release](#first-production-release)). Partially applied,
divergent or newer database history fails closed. A Wrangler dry run or `/healthz` response does not
prove the applied database state or registry availability.

The immutable staging receipt records artifact ID/digest, release/controller SHAs, actual per-script
Worker deployment/version IDs, the container application/namespace/image identity of every unit the
snapshot still names an image for, applied schema and
successful smoke. A new snapshot names none (#1606), so its Worker observations carry no container
identity, and the convergence rule below applies only to a snapshot that does. Container identity is
read only after the application's configuration converges: an image change creates an asynchronous
rollout, so the receipt reads `configuration.image` at most
`CONTAINER_ATTEMPTS` times (12 in `cd.yml`), waiting `CONTAINER_RETRY_DELAY` seconds between reads —
the first read is immediate, so the wait budget is 11 x 15 s = 165 s, not 12 x 15 s — and caps every
read at `CONTAINER_READ_TIMEOUT` seconds (30), so one hung `wrangler containers info` is a failed
attempt the next read retries instead of a stall to the job timeout. A receipt that does not converge
fails naming the expected digest, the last observed digest, the attempt count, the wait budget and the
last read failure (#1683). It proves B was tested.
Later C staging can proceed while B waits for approval; production must still pass fresh
baseline/ledger checks before promoting B. Version IDs are script-scoped and are not expected
to match between staging and production.

The same artifact carries `evidence.json`, the probe transcript the deploy lane recorded beside the
receipt ([post-deploy acceptance evidence](post-deploy-evidence.md)): a platform read-back taken at
probe time plus the HTTP answers a verification seat cannot ask for itself, since every staging origin
is behind Cloudflare Access (#1695). It also carries `observability-canary.json`, the staging
observability export's leak canary ([`observability-export.md`](observability-export.md)). One
artifact and one digest bind the three documents to each other, not to a run:
`verify-evidence.mjs --fetch` still reads only `receipt.json` and `evidence.json`, holds the
artifact's `staging-receipt-<run>-<attempt>` name to the run it fetched and to the run and attempt
both documents record, and refuses to report a criterion satisfied while either binding fails.

Native Minitest tests under `.github/test/` cover admission, source closure, archives, configurations,
remote identity validation, receipt validation and workflow order. The real Wrangler bundling test
also executes in CI's `delivery-toolchain` job, which runs after a successful `plan` when its
`delivery` or `deps` output is true, and skips a draft pull request. The
[assertion map](../iterations/production-readiness-2026-08/SELECTED-ARTIFACT-ASSERTION-MAP.md)
traces every replaced CD contract. See [ADR 0007](../adr/0007-selected-release-artifacts.md) for the
activation prerequisites: deployed ledger preflight, same-lock revalidation, runtime secrets,
baseline cutover and production routing must be established before this controller can deliver
successfully. Local tests do not prove those platform gates.

### Container application retirement (#1589 migrator, #1605 edge)

Two Workers used to own a container, and each one's retirement is a CD step rather than a
configuration edit. The migrator applies both live migration owners in Worker code; it no longer
builds or carries a container image. Each root, staging and production Wrangler migration chain
preserves the historical `MigrationContainer` creation tag and appends the unique
`v3-retire-migration-container` `deleted_classes` tag. `MigratorApplyLock` remains bound in every
ring because it serializes and revalidates the live apply. The edge carries no container either
(#1605): every ring preserves the `v1` tag that created `RuntimeContainer` and appends a `v6`
`deleted_classes` tag in the shape `v5` used for `RunSweeper`, while `EdgeGuard` and `AgentSession`
stay bound.

The environment-scoped CD job performs retirement in this order:

1. Call the already-serving migrator's authenticated `/preflight`.
2. Retire the migrator application, then the edge application
   (`scripts/delivery/retire-migrator-container.sh`, `scripts/delivery/retire-edge-container.sh`,
   both on the shared `scripts/delivery/container-application-retirement.sh`). If the selected
   environment config for that unit has no container and includes its class-deletion tag, the
   helper lists every application page and deletes only the pinned old environment application by
   ID: `migrator-{staging,production}-migrationcontainer-{staging,production}` and, as wrangler
   resolves an environment ring's name from its script name, `animichi-staging-runtimecontainer-staging`
   and `animichi-runtimecontainer-production`. Absence is an idempotent success only after the
   cursor is exhausted; API, malformed-page, repeated-cursor, page-limit or duplicate exact-name
   failures fail closed.
3. Deploy the selected migrator bundle and its `deleted_classes` migration, then wait for the native
   graph and continue the normal database and service chain.
4. Publish the selected services — the `api` bundle among them — so its class deletion is
   deployed only after its application is gone.

This order is deliberate. Cloudflare's
[legacy Durable Object migration guide](https://developers.cloudflare.com/durable-objects/reference/durable-object-class-migrations-legacy/)
requires removing the binding and code and deploying a unique `deleted_classes` migration; an
environment migration array overrides the root array. The
[container deploy guide](https://developers.cloudflare.com/containers/guides/deploy/) says the
Worker becomes active before container configuration is processed and the deployment is not
transactional. The
[Wrangler container commands](https://developers.cloudflare.com/workers/wrangler/commands/containers/)
define `containers delete` as application deletion, while image deletion is a separate command.
Wrangler's `deployContainers` path — 4.114.0 when this was measured; re-check it against the
version `pnpm-lock.yaml` resolves for the catalog's wrangler range — only creates or updates
applications that remain in configuration, so omission does not establish application deletion;
`deleteCommand` invokes `ApplicationsService.deleteApplication` explicitly. Its generated
application-list client uses `GET /containers/dash/applications`, sends `page_token`, and returns
`result_info.next_page_token`; the JSON CLI path consumes only one such page. The CD helper uses the
same pinned API contract with the existing account and bearer-token authority, following each
non-empty cursor to a bounded exhaustion before it can prove absence. CD therefore deletes each old
application while its class still exists, before it deploys the binding/code removal and class
deletion. It does not delete registry images or touch any other container application.

A snapshot that still declares a container skips this retirement, but no such snapshot is
selectable: #1606 removed the agent image — the edge container's image — from the release model,
and no build has named the migrator image since that container was retired (#1589), so snapshot
verification refuses any image a manifest names. What clears such an application is the
first snapshot built after #1605: its edge config declares no container and carries the deletion
tag, so the retirement runs and deletes the application the old snapshot left behind. A new snapshot
names no container image at all and requires an empty container observation for every observed
Worker. The post-merge staging receipt is the first platform proof of the final state; unit and
dry-run tests are not substitutes for it.

## Edge Topology

```text
Browser
  ├─ static paths ───────────────────────────────▶ Cloudflare ASSETS
  ├─ /img/* ─────────────────────────────────────▶ Worker image proxy/cache
  ├─ /healthz ───────────────────────────────────▶ Worker readiness answer (`{"status":"ok"}`)
  ├─ /catalog/* ─────────────────────────────────▶ Worker → CATALOG service binding → catalog Worker
  │                                                          └─ Neon Postgres/PostGIS via a per-request Prisma runtime (`DATABASE_URL`)
  └─ /v1/* ── auth at Worker edge ───────────────▶ Worker gateway → native `AgentSession` DO
                                                            ├─ Neon Postgres (`AGENT_SVC_DATABASE_URL`)
                                                            ├─ catalog read path (`CATALOG` service binding)
                                                            └─ MiMo primary (`MIMO_API_KEY`)
```

The hybrid topology runs the edge Worker plus the catalog and users Workers. The main `seichijunrei` Worker
(`workers/api/src/entry.ts`) routes `/catalog/*` to the separate `catalog` Worker
(`workers/catalog/wrangler.toml`) via a wrangler service binding (`env.CATALOG.fetch`), and the
native agent tier reaches the catalog through that same binding
(`workers/api/src/agent/host/native-bootstrap.ts`). Deploy order: catalog Worker first (so
`service = "catalog"` resolves), then the main Worker.

Catalog and users Workers query Neon as Prisma 8 builder plans over the contract the migration
chain generates, on a runtime acquired per request and released on scope exit. That one chain in
`packages/db-schema/migrations/` is the only Neon schema authority for all three. See
[`migrations.md`](./migrations.md) before changing a table or deploy step.

The deployment target stays intentionally thin. The Worker owns routing and edge auth, and hosts
the agent tier; callers' raw credentials never leave the gateway.

## Trust Boundaries

| Layer | Responsibility | Secrets/config it should see |
|---|---|---|
| Web app (`apps/web`) | SSR browser surface, deployed as its own Worker on its own route | none of this Worker's secrets |
| Worker edge | Route match, JWT auth, identity injection, native agent turns | `NEON_AUTH_JWKS_URL`, `AGENT_SVC_DATABASE_URL`, `MIMO_API_KEY` |

Current hardening rule: the Worker strips the raw `Authorization` header before routing and the
native agent tier sees only trusted `X-User-Id` / `X-User-Type` identity. `/v1/users/*` is
forwarded to the `USERS` service binding with that same identity.

## Auth Flow

Worker auth is implemented in `workers/api/src/identity/auth.ts`:

- JWT flow: `authenticate()` verifies the token signature locally against the branch's Neon Auth JWKS (jose `createRemoteJWKSet`, cached per isolate) — no per-request round-trip to the auth origin. AUTH-2 #950 hard cut: `NEON_AUTH_JWKS_URL` is the edge's ONLY identity source; issuer/audience are derived from it (EdDSA), and the injected `X-User-Id` is the token `sub`.
- Staging and production each verify their own Neon Auth branch (`NEON_AUTH_JWKS_URL` in `workers/api/wrangler.toml`). An edge Worker without that address fails closed on any bearer.
- `sk_*` API keys are gone (AUTH-1 #945): an `sk_*` Bearer token is rejected as invalid — there is no `api_keys` lookup and no "agent" identity class.
- Forwarding flow: the Worker injects `X-User-Id` and `X-User-Type`, deletes `Authorization`, and hands the request to the native agent tier; `/v1/users/*` goes to the `USERS` service binding with the same identity headers (users trusts only the edge-forwarded identity).

Auth expectations:

- `/v1/*` always requires `Authorization: Bearer ...`
- `/healthz` and static assets bypass auth
- the agent tier trusts only the Worker-injected identity headers; it is not the auth enforcement point

## Environment by Boundary

### Worker edge

Required at deploy time:

- `NEON_AUTH_JWKS_URL` — the environment's own Neon Auth branch; unset fails closed
- `AGENT_SVC_DATABASE_URL` — the `agent_svc` role Neon DSN, bound from the Cloudflare Secrets
  Store (`[[env.<env>.secrets_store_secrets]]` in `workers/api/wrangler.toml`) and resolved by
  the native agent host directly. The `SUPABASE_DB_URL` name has no consumer; see
  `docs/ops/prod-dsn-cutover.md`.
- `MIMO_API_KEY` for the primary `mimo-v2.6-flash` model — the runtime is MiMo-only (owner decision
  2026-09-15): no DeepSeek secret is required, provisioned, bound, or forwarded

The edge JWT path verifies against the branch's public JWKS — no Supabase/anon key is involved
(AUTH-2 #950).

### Agent tier

The native `AgentSession` Durable Object runs inside the edge Worker; these are the keys it reads
besides the bindings above:

- `APP_ENV` — the deployed environment's own name, from `wrangler.toml`'s per-environment `[vars]`
  block (`development` / `staging` / `production`), NOT a GitHub secret.

- `EDGE_SHOWCASE_MODE` — retired (2026-10-03, #1975): no Worker reads a showcase
  flag anymore. Production's functional routes simply open at the next release
  promotion — that promotion's approval is the only gate left: once the
  production release is approved, the public catalog read and the anonymous
  chat are open, and the login-required routes serve a signed-in member
  (2026-12-09: production declares its Neon Auth branch and its anonymous
  access). The former owner-side check "production answers 403 after a
  promotion" no longer applies: a promoted production serves the public routes
  it ships. Before the retirement this was the worker-side half of "prod is a
  landing-only showcase" (GOAL C):
  `"true"` (production) made every functional route (`/v1/*`, `/v1/users/*`, the
  public catalog read) answer 403 `showcase_denied` before any binding was
  touched, and unset/empty/malformed values failed closed.
- `ANON_RATE_LIMIT` / `ANON_RATE_LIMIT_WINDOW_SECONDS`, `AUTH_RATE_LIMIT` /
  `AUTH_RATE_LIMIT_WINDOW_SECONDS` — the burst windows; the layered rollback procedure is
  `docs/ops/rate-limit-rollback.md`
- `ANON_DAILY_COST_BUDGET_USD` (optional — the global anonymous daily-dollar circuit breaker,
  X4/#274; unset means 5, and `0` refuses every guest turn rather than lifting the limit)
- `ANON_DAILY_MESSAGE_QUOTA` (optional — the per-identity anonymous daily message quota,
  S1.10/#282, a fairness/UX mechanism rather than a defense line; `0` or unset disables it, unlike
  the budget above)
- `AUTH_DAILY_MESSAGE_QUOTA` (optional — the per-user signed-in daily message quota, metered
  against `user_daily_message_count`; `0` or unset disables it, same convention as the anonymous
  quota)
- `AUTH_DAILY_COST_BUDGET_USD` (optional — the shared daily-dollar ceiling across every
  platform-paid signed-in turn, checked once, at admission; unset means 10, and `0` refuses every
  such turn rather than lifting the limit, so to relax it, raise it. BYOK turns never touch either
  signed-in ceiling)
- `AUTH_TURN_COST_RESERVE_USD` (optional — what a signed-in turn counts against that ceiling from
  admission until it settles and its real cost is known, for ten minutes at most; unset means 0.1.
  The budget divided by it is roughly how many such turns can be in flight at once on a fresh day:
  100 at 10 and 0.1. `0` holds nothing back, so a burst can overspend the ceiling)

**There is a second, unrelated `APP_ENV`** — `apps/web/wrangler.jsonc`'s per-env `vars`, read by
`apps/web/src/server/noindex-plugin.ts`. Same name, same meaning, **opposite behaviour when
absent**: the web app's is fail-**open-to-noindex** (assume non-production and send
`X-Robots-Tag`). Do not "unify" the two without deciding which cost you are choosing. Guarded by
`apps/web/tests/unit/wrangler-app-env.test.ts`, which also pins the top-level block: its `name` is
the production Worker, so a `wrangler deploy` without `--env` would otherwise publish to production
with no `APP_ENV` and silently deindex the site.

The remaining Python-era declarations in `wrangler.toml` — `CORS_ALLOWED_ORIGIN`,
`LOGFIRE_TOKEN`, `GOOGLE_MAPS_API_KEY`,
`ZEN_GO_API_KEY`, `OPENAI_COMPAT_*` — have no deployed consumer. The Python tree they served is
gone (#1607); retiring each declaration, with the preflight and infra checks that name it, is
separate work. Do not treat them as live configuration. (The Python-era `DEFAULT_AGENT_MODEL` and
`FALLBACK_AGENT_MODEL` staging vars left with #1934; the same-named GitHub Actions variables were
deleted on 2026-11-23, and `.github/test/workflow-variables.test.rb` pins the two repository
variables that remain.)

## Cloudflare Workers Path

Production runs on Cloudflare Workers. `wrangler deploy` publishes each Worker's bundle from the
sealed release snapshot; no image build or container registry handoff is part of the current
runtime.

Requirements:

- Wrangler 4+
- GitHub Actions uses `cloudflare/wrangler-action@v4` with `wranglerVersion: "4.79.0"`

Routing defined by `wrangler.toml`:

- `/healthz` is answered by the edge Worker itself (`{"status":"ok"}`) without reading a binding
- `/v1/*` runs through the Worker gateway, which authenticates and then drives the native
  `AgentSession` Durable Object in the same Worker
- `/v1/users/*` goes to the `USERS` service binding, trusting only the edge-forwarded identity headers (it no longer verifies its own JWT — AUTH-2 #950)
- `/catalog/public/*` is the one anonymous catalog surface: the edge zone route sends it to the
  edge Worker, which forwards only the two allowlisted reads — `anime-overview/:id` and `popular`
  (declared once in `packages/contract/src/public-catalog.ts`) — to the private `CATALOG` binding
- `/img/*` runs through the Worker image proxy/cache
- everything else answers a JSON `404 not_found`

<!-- historical: retired in #537 -->
Issue #537 removed the bundled legacy static frontend and with it the `[assets]` binding: this
Worker has **no** HTML surface. `apps/web` (TanStack Start) deploys as its own Worker and owns
every page. Route ownership for the apex is declared in Pulumi (`infra/index.ts`, #541): until
`webRoutesEnabled` is on, the edge Worker may have no public hostname at all
(`workers_dev = false`). `apps/web` owns HTML on its Worker hostname; the edge Worker is API +
proxy only (`/v1/*`, `/healthz`, `/img/*`, `/tiles/*`, one public catalog read).

## Deploy Sequence

There is one workflow-backed deploy path: an artifact ID dispatch to `CD` on main — automatic for
each successful main push's own snapshot, manual for any other selected artifact. The builder never
deploys and tags never trigger deployment.

### Schema change policy

Neon migrations run from the Prisma chain before the Worker rollout, but the previously published
Worker version can still serve traffic while that step is running. A destructive change can therefore briefly break
old code that still reads or writes the removed schema; the `route_anime` release, for example,
dropped `routes.bangumi_id` in the same release that changed the writer. For schema changes where
that overlap matters, use expand/contract: add the replacement first, deploy compatible readers
and writers, then remove the old column in a later release. Today’s infrequent, approval-gated
cadence keeps this window low-risk, but it does not make destructive same-release changes safe by
construction. The full authoring/apply boundary is [`migrations.md`](./migrations.md).

### Migration promotion

The selected artifact carries Prisma's unchanged `contract.json` and complete native migration
directory beside the migrator bundle. The controller checks every source byte against the
selected release commit; newer graph files cannot enter an older selected artifact.

CD publishes the selected migration executor first. An older executor cannot preview a migration
graph it does not carry, so there is nothing worth asking it beforehand: `/healthz` must report the
selected contract's own `prismaTarget`, and a request naming any other identity is refused before
any database contact. Then CD calls `/preflight` with `expectedPrismaRef` read from the selected
contract's `storageHash`. Public Prisma `executeMigrateShowPlan` reads the actual marker and graph
without applying DDL. Its configured `contractHash` is not proof of the selected or installed
target; the receipt uses the requested target, native path and live marker. The topology apply and
service publication occur only after this preview succeeds; the database-access apply does too in
staging, and comes before the migrator's publication in production
([First production release](#first-production-release)).

`scripts/delivery/migrate-through-worker.sh <environment>` sends the same Prisma ref to `/migrate`
using the existing `animichi:github-actions:migrator` OIDC audience. Under the fixed apply Durable
Object lock, the endpoint revalidates that identity before any DDL — a prior preview is no
authority — and then hands the selected snapshot to Prisma's public control client, which owns the
transactions, the advisory lock and the marker. One authority owns the whole data plane (#1634),
so there is no cross-owner transaction to leave half-committed.

The final read-only observation must show the exact selected Prisma target and installed marker,
with no pending migrations. Staging receipt verification compares that marker with the contract in
the same selected artifact. SQL and secret failures return stable codes, never internal exception
messages.

CD's staging job rebuilds staging only when its schema is stranded on a retired chain and the
owner's committed records approve what the rebuild drops. That happened once, for the Prisma flip
(#1625). A regenerated Prisma chain, which leaves staging's marker outside the repository's
migration graph, is refused by name until the owner records a rebuild. Before the migrator's preview,
`infra/database-access/reset-staging-baseline.sh` reads the staging branch. For the flip it acts
when there is no `prisma_contract.marker` `app` row and `public` still holds tables the retired
Atlas chain left. It prints every `public` table with its row count, refuses by name if a table other than an
extension's or the Atlas ledger holds a row and is not named in
`infra/database-access/reset-staging-baseline.approved-rows` (the owner's dated approval, #1781),
takes the `staging-before-prisma-baseline` branch, and drops and recreates `public` in one
transaction. An `app` marker beside the Atlas ledger is neither state: the script refuses it, naming
each marker row's `space` and exact `updated_at` and what the chain left. Nobody drops that marker
by hand. The owner's dated decision that it is stale is a committed record,
`infra/database-access/reset-staging-baseline.approved-marker`, naming every row exactly as the
refusal prints it. It approves the whole `prisma_contract` schema, not one row: with it the rebuild
takes the backup branch and then drops that schema's three tables (`marker`, `ledger`, `contract`)
by name and the schema itself, without `CASCADE`, in one transaction as `migrator`, their owner —
the chain created them as itself, and `neondb_owner` is no member of it (#1949) — and rebuilds
`public` in a second transaction as `neondb_owner`; any other object in or depending on the schema
rolls the migrator's transaction back, and a reused backup older than the schema's last write
refuses. If the owner's transaction fails after the migrator's has committed, the next run
finishes the rebuild: with no marker schema left, it takes the leftovers path, whose reset is the
owner's transaction alone. Every
later run against a completed reset is a named no-op.

An `app` marker with no Atlas ledger is the Prisma chain's, and the script leaves it to the
migrator while the repository's migration graph carries it, as it does today. The graph is read the
way Prisma's planner builds it: every `packages/db-schema/migrations/app/*/migration.json` is
one edge, and its `from` and `to` are nodes. The marker's `core_hash` must equal one of them exactly.
A graph directory with no manifest, or a manifest that is not exactly one JSON value with string
hashes (an empty or blank file, two values, a file that does not parse), is a refusal by name, never
a missing edge. A marker that is no node is an old chain's.
Regenerating the chain changes every hash, which the Prisma 8 upgrade the owner decided on
2026-11-21 does, and the migrator's Prisma then refuses the marker as `MIGRATION.MARKER_MISMATCH`
before any DDL. The script refuses that state by name. Its output ends with one line for each
marker row (`prisma_contract.marker space=… updated_at=… core_hash=…`) and one for each table in
`public` (`public.<table> <n> rows`). The rebuild also drops the rest of the `prisma_contract`
schema, its `ledger` and `contract` tables: the refusal's text names them without listing their
rows, and the rebuild's `pre-state:` lines count them. The owner's
dated decision to rebuild is a committed record, `infra/database-access/reset-staging-baseline.approved-old-chain`.
It names every printed marker and table line exactly, beside comments; another count, instant, hash or table,
or a line that is not one of them, refuses. With the record, the rebuild takes a backup branch named
after the marker it replaces, `staging-before-rebuild-<first 12 hex of the hash>`: the Atlas
rebuild's branch, or an earlier old chain's, predates the marker schema's last write and would
refuse forever. It then drops the marker schema as `migrator` and rebuilds `public` as
`neondb_owner`, in the same two transactions, and the Atlas path's approved rows play no part. A row
count that changes before the CD run that reads the record (a cron, QA traffic) makes that run
refuse again and print the current lines, which the record must name instead. If the owner's
transaction fails after the migrator's, the next run finds no marker schema and finishes the rebuild
when `public` is still exactly what the record's `public.` lines name. If `public` has changed, the
record no longer stands for its rows, and the run falls through to the Atlas path's approved rows.
It refuses, naming `reset-staging-baseline.approved-rows`, when a table holding rows is not one of
that file's seven; otherwise it proceeds under that approval with the Atlas path's backup,
`staging-before-prisma-baseline`, reusing the Atlas rebuild's branch if it still stands. To re-sign, replace
the record's `public.` lines with that run's `pre-state:` lines, each without its `pre-state: `
prefix, and keep the record's marker line, which names the backup. Once rebuilt, every run
is a named no-op, and once the migrator has applied the chain, the marker is a node again. The
record approves nothing that can recur; delete it after the rebuild. It is for a rebuild the owner
decided: a migration that applied on staging and was then reverted leaves the marker outside the
graph too, and draws the same refusal, but its remedy is still a forward fix or a PITR
(`docs/agents/database-and-migrations.md`).

The migrator
refuses a database still carrying the Atlas ledger as `atlas_leftovers_present` on `/preflight` and
`/migrate`, before any DDL, so a rebuild that did not happen fails by name rather than with 42710
inside the apply; the preflight step's log then points back at the rebuild step's own account. Production has no such step: a production database left on
another chain requires an explicit recovery decision. **Production promotion is protected only by the `production`
GitHub environment's approval** — the artifact-level baseline gate was deleted rather than
rehoused, and [#1621](https://github.com/lifeodyssey/animichi/issues/1621) records the residual
risk and the conditions under which an artifact-level check comes back. The migrator's role and the
secrets it binds are the production job's own to create ([First production release](#first-production-release)).
Staging and production retain separate DSN bindings and exact main-controller OIDC
policies. CI receives no database credential and does not run direct database migrations; the
staging rebuild above is the one step that reaches the database without the migrator, and it
applies no migration.

Expand/contract remains necessary: schema is applied before its consumers, and a Worker rollback
does not reverse migrations. Follow [migrations.md](migrations.md) and
[neon-backup-rpo.md](neon-backup-rpo.md) for provisioning or recovery.

### First production release

The full CD job has the following dependencies when production starts empty. For the first
catalog fill, follow [Catalog-only production deployment](#catalog-only-production-deployment).

| Step | What it needs | What gave it that |
| --- | --- | --- |
| Apply database access | the five runtime vendor keys in the ESC environment `lifeodyssey/animichi/prod`: `MIMO_API_KEY`, `ZEN_GO_API_KEY`, `GOOGLE_MAPS_API_KEY`, `LOGFIRE_TOKEN` and `INGEST_SIGNING_KEY` | the owner, before the run. It reads no table: it creates the `migrator` role and every stored secret |
| Publish the selected migrator | its four secrets; wrangler refuses to publish a Worker bound to a missing one | Apply database access, which is why production runs that first |
| Preview the native graph | the migrator, answering at `MIGRATOR_PRODUCTION_URL` | the publication; the repository variable, set before the run. An empty database previews as `empty` |
| Apply topology | a Cloudflare token with the prod stack's permissions | the ESC environment. It creates the R2 buckets the Workers bind |
| Apply the migration chain | the right to create tables in schema `public` | the owner, before the run (below). The five service roles are the migrator's own to create |
| Publish the selected services | their secrets and buckets; catalog and users before the API Worker that binds them | the two Pulumi applies; the order in `publish-services.sh` |
| Smoke the release | a public origin | nothing yet: the smoke records `domain-closed` |

**The owner grants the migrator schema `public` once, before the run**, in the Neon SQL editor, on the
production branch, in the database `neondb`, as its owner `neondb_owner`:

```sql
GRANT USAGE, CREATE ON SCHEMA public TO neon_superuser WITH GRANT OPTION;
SELECT current_database(), current_user, has_schema_privilege('neon_superuser', 'public', 'CREATE');
```

The second line has to answer `neondb`, `neondb_owner` and `true`. Every database has its own schema
`public`, so the grant succeeds in the wrong one too, and the mistake shows only when the chain
creates its first table.

PostgreSQL lets only the database's owner create tables there, and `migrator`, a member of Neon's
`neon_superuser`, is not it. The grant names that group because `migrator` does not exist until the
run creates it. Without the grant, the chain stops at its first table with `permission denied for
schema public` and changes nothing. Staging has the same right from `reset-staging-baseline.sql`.

A run that stops part-way is continued with **Re-run failed jobs** and another approval: Pulumi keeps
what it created, a publication repeats, and a failed chain rolls back whole. A newer run waiting for
the same approval holds the `cd-production` group and has to be rejected first.

### Catalog-only production deployment

Only the owner dispatches `catalog-prod-deploy.yml` on `main`. Agents never dispatch it. Use this
path to fill the catalog before publishing users, API or web.

1. Choose the release snapshot containing both the production migrator's new workflow ref and the
   `launch-first-fill` catalog. Check main CI and the successful staging receipt for that snapshot.
   Record both artifact IDs. Leave **CD / production** unapproved.
2. Use [Production topology](#production-topology-without-a-full-promotion) with those IDs.
   Preview first. Stop on any deletion or unexpected domain or route change. After approval and
   apply, confirm the private `catalog-media` and `catalog-snapshots` buckets exist.
3. Complete the [production schema grant and ESC prerequisites](#first-production-release).
   Check that the signing key matches Fly, that `CLOUDFLARE_API_TOKEN` is available in prod ESC
   and that `MIGRATOR_PRODUCTION_URL` names the production migrator HTTPS origin. Confirm the
   legacy `migrator-production-migrationcontainer-production` application is absent. If present,
   stop for a separate retirement decision. This workflow never deletes it.
4. Dispatch with `artifact_id` and `staging_receipt_id`. Approve **Catalog production / deploy**
   only. Keep topology and full promotion out of this window. Selection and the step immediately
   before database access refuse an active full promotion. The groups are independent and CD
   does not check for a catalog run.
5. After approval, the job rechecks both digests and verifies the sealed configuration and compiled
   launch mode. It applies shared database access, publishes the migrator, previews and applies the
   chain, verifies the schema and publishes catalog. Check `catalog-receipt.json` in
   `catalog-receipt-<run>-<attempt>` for the source SHA, deployment and version IDs, and binding
   names. The readback requires one version serving 100% with the selected SHA tag.
   With `cloudflareZoneId` in the sealed production stack file, the deploy token must read
   Workers Routes on that zone. The only route targeting `catalog` must be
   `animichi.com/catalog/admin/launch-slot`. Before zone configuration, expect a notice
   that live route readback was deferred. The receipt alone cannot prove DNS reachability.

If a step fails, check what is already live before approving a retry. A failed receipt can follow
a successful deployment with active crons. Use **Re-run failed jobs** after correcting the cause.
For rollback select a compatible earlier first-fill snapshot with an unexpired matching staging
receipt, or stage a reviewed correction. Ordinary daily bundles are refused. Redeploying code
does not undo database migrations or restore an earlier snapshot.

### Manual launch recovery

Only the owner dispatches `catalog-launch-rerun.yml` from `main` and approves the production
job. Complete the [two-step ESC setup](secrets.md#catalog-launch-recovery) first. Confirm a
proxied DNS record for the `animichi.com` apex and the exact Workers route. A route does
not create DNS. If the apex is still closed, leave the workflow unused until approved cutover.
Do not create a wildcard, a workers.dev host or a separate custom domain for this operation.

1. Check [slot evidence](post-deploy-evidence.md#catalog_launch_slot--one-decision-per-launch-slot)
   and the daily ledger. Enter today's UTC date, slot `a`, `b` or `c`, expected attempt and
   a short reason without secrets. Use 1 for a missed start once its UTC slot arrives, or
   2 for a failed or partial first attempt. Cron and HTTP share the same 28 attempts per day.
2. The job sends one synchronous `POST https://animichi.com/catalog/admin/launch-slot` with
   no query string or trailing slash. The request times out at 18 minutes and the job at 20.
   HTTP 200 includes idempotent skips. Check settlement and the snapshot pointer before
   declaring success. HTTP 409 indicates a state conflict and 429 a limit.
3. A disconnect can leave a committed or running claim. Recheck run and slot evidence.
   Only the next attempt can reclaim a running predecessor older than 15 minutes. Replaying
   the same key cannot take it over. Keep the ledger and all run rows intact.

### First catalog publication and staging cutover

Production fetches fresh Anitabi data through [Fly egress](anitabi-egress.md#productions-first-catalog-seed-owner-decision-2026-12-28)
and publishes the public catalog to its private R2 bucket. The only direct production catalog
route is the bearer-protected [launch recovery endpoint](#manual-launch-recovery).
First fill blocks production canary, full-ingest and
manual ingest RPC calls. Never seed production from staging.

Staging runs only at **03:00 UTC**. The former hourly `:37` trigger is removed and a delayed
delivery does nothing. Without `PROD_SNAPSHOT` the import does nothing, even when staging has
its own snapshot bucket. With the binding, staging can read the current production manifest
and its six declared objects through `SnapshotReadEntrypoint`. It has no production bucket
credentials or write access. Import **replaces six staging tables** in one transaction.

Record the UTC time, artifact ID, commit, Worker versions and counts at each step.

1. Confirm Fly egress approval, complete the [catalog deployment](#catalog-only-production-deployment)
   and verify the migration result and catalog receipt. Keep domains closed.
2. Check batches A, B and C at 08:17, 10:17 and 12:17 UTC. The fixed manifest has 21 works
   (3 × 7). The ceiling is **28 work attempts per UTC day**, including up to seven rerun attempts.
   With one retry per transient failure, 28 × 2 = 56 data requests fit the shared 70 per hour
   pool. The 21 distinct works fit the 35 per UTC day limit. Check the
   [shared limits](anitabi-egress.md#rate-ceiling) before planning any rerun.
   Inspect `catalog_launch_slot` by UTC day and batch. A skipped slot leaves its first claim
   available. Cron and manual attempt one share the same run ID. Attempt two adds `-r2`.
   A running predecessor must be older than 15 minutes before recovery can mark it failed.
   Preserve all run rows. Follow [manual launch recovery](#manual-launch-recovery).
   On `daily_attempt_budget_insufficient` or `daily_attempt_budget`, wait for the next UTC day
   before starting more work. A verified 21/21 fill can still replay publication at zero cost.
   Record persistent 5xx or 408 failures, empty results and validation failures and continue
   the batch. A 429 or system refusal (`ceiling`, `auth`, `configuration`, `unmarked` or an
   operation or method mismatch) stops the slot immediately without retry. Wait for all
   21/21 works to verify before publication. Verify the R2 pointer, snapshot and source run IDs, creation time and
   the hashes, sizes, counts, references and provenance of `works`, `points`, `aliases`, `series`,
   `provenance` and `media`. First fill fetches no thumbnails. The media object may have zero rows
   and the media bucket may be empty. The first snapshot has no predecessor to restore.
3. Back up staging, test the restore and have the owner sign off on the backup, data differences
   and replacement. **Only after the first verified production snapshot and that approval**,
   restore the staging service binding in a separate change. Bind `PROD_SNAPSHOT` to service
   `catalog`, entrypoint `SnapshotReadEntrypoint`. Verify staging CD only for that change.
4. After 03:00 UTC compare the imported ID, per-work point counts, sources and sample images.
   A changed snapshot during download, failed validation or failed transaction leaves the old
   catalog intact. Replaying an ID skips replacement. A different ID must be newer. To pause,
   remove the binding through CD. Recover an already replaced catalog from the approved backup.
5. Verify and separately approve a normal-mode release through full CD. Check the production `:17` pending
   drain and TTL refresh, 04:00 seed and 06:00 daily run. Confirm publication and staging import
   before the owner opens domains through the separate production topology workflow.

### Read-only migration preflight (#1575)

The migrator exposes authenticated `POST /preflight` for the selected-artifact
controller. It sends exactly `{expectedPrismaRef}` from its
verified artifact, with a main-ref GitHub OIDC token for the existing
environment-selected migrator policy. The key set is compared by exact match, so an
added field is an invalid request rather than an ignored one. Public Prisma
`executeMigrateShowPlan` reads the live marker and the forward path without
initializing a schema, and the endpoint returns `200 {compatible:true, prisma:
{targetHash, markerHash, migrations, usedLiveMarker}}`. Unknown metadata or an
unusable database path fails closed.

An identity this bundle does not carry returns retryable `409 stale_prisma_bundle`
naming the `prismaTarget` it does carry; an unusable forward path returns a stable
`422` refusal. Missing identity is 401,
disallowed identity 403, malformed metadata 400 (oversized input 413), and
secret/driver unavailability 503. Responses are `Cache-Control: no-store` and contain
no database credentials or driver messages. `/healthz` still describes the bundle.

Bootstrap must use the previous authorized main-push CD path before activating selected-artifact CD. Record the deployed
version, artifact identity, environment, request metadata digest and sanitized
HTTP status/body for a signed read-only call plus unauthenticated and wrong-environment
refusals. A state refusal is evidence of the endpoint and that state, not permission
to reset or apply. Record production observations separately after its environment
approval. These platform observations remain pending until actually performed.
#1564 must not activate while either target returns 404/unavailable; it must repeat
the comparison inside the existing apply lock before mutation. Preflight alone does
not protect against a later apply racing this snapshot. #1575 delivered that read-only endpoint;
#1564 adds the bounded apply metadata and actual lock-held revalidation described above.
Local code and database tests do not replace the pending live bootstrap observations.


### Select and promote (`.github/workflows/cd.yml`)

1. Every successful `Release build` run on main dispatches `CD` for its own
   `release-snapshot-<sha>-<attempt>` artifact, so staging needs no manual action; the artifact ID
   and digest are still shown in that run's summary. Intermediate or old cohort artifacts are not
   eligible.
2. To deploy a different release instead — an older artifact, a re-deploy, a rollback — dispatch
   `CD` with `--ref main` and that `artifact_id`, for example
   `gh workflow run cd.yml --ref main -f artifact_id=<existing-id>`. The workflow verifies provenance
   and the complete snapshot before opening environment credentials.
3. Staging publishes the complete selected snapshot, smokes the edge and web workers.dev surfaces,
   times catalog's first database request right after the smoke (one cold and one warm request,
   each logged with the `Server-Timing` staging's edge and catalog answer it with,
   `.github/scripts/catalog-first-request.sh`), and uploads an immutable receipt. Failure stops
   promotion.
4. Inspect that release's receipt before approving the actual `production` environment job, and first
   check for an open failure alert on the revision it names: `is:issue is:open in:title "Failure
   alert:"` lists them, and an alert on the receipt's `source_sha` means that revision's own CI
   failed — do not approve. After approval the job re-downloads the same ID/digest, verifies the
   receipt, applies database access and publishes the migrator, which then checks the selected
   migrations against production's database before the job applies the topology or a migration, or
   publishes a service.
   Production observes its own script-scoped version/deployment IDs and smokes `https://animichi.com`
   after publication. The receipt and the job summary say what that smoke established: `passed`;
   `domain-closed`, when the selected topology does not open the domain; or `challenged`, when
   the check is incomplete because every attempt met a Cloudflare challenge page
   (`cf-mitigated: challenge`) on one surface or both, as the zone's Bot Fight Mode gives GitHub's
   runners. The summary then says which surface was checked, if either was. Any other answer fails
   the job.

Rejecting production affects that run only. It does not block another staging selection. Rerunning
uses the same selected artifact; if its artifact or receipt expired, select an available eligible
release explicitly. A new main push deploys its own correction to staging and still needs its own
production approval.

### Production topology without a full promotion

`.github/workflows/production-topology.yml` applies a snapshot's `release/foundation/infra` program
to the prod stack and nothing else: no Worker, migration, database access, service publication,
production receipt, or production's current baseline and ledger. It is how the domain opens before
the production upgrade: the owner chose a topology-only production path on 2026-11-25, and its
design, accepted with its pull request, is [ADR 0010](../adr/0010-production-topology-without-promotion.md).
**Only the owner dispatches it**; agents never dispatch a production workflow.

Before run 0 the owner confirms:

- **"Prevent self-review" is off** on the `production` environment. With it on, the person who starts
  a deployment cannot approve it ([deployments and environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)),
  so the owner could not approve the run the owner dispatched, and nobody else dispatches it.
- **`show_diff` stays `false` until** every sensitive value in the prod stack's config and in the
  `lifeodyssey/animichi/prod` ESC environment is confirmed marked secret. The default preview names
  each resource's operation and, for an update, the changed properties, but prints no values, so a
  deletion still shows; neither Pulumi step prints stack outputs. `show_diff: true` prints the full
  property diff, values included, into a log any signed-in GitHub account can read.
- The zone is active, and the plan allows the apex Custom Domain, the four-issuer CAA set and the one
  rate-limit rule `infra/src/hardening.ts` declares.
- The history: 251 production deployments since 2026-08-24, none successful, and no production job
  since 2026-09-23. Nobody knows what the prod stack's last apply left.
- The prompt to approve is **"Production topology / apply"**. A waiting `CD / production` is the
  full promotion, not this run. **Don't approve a `CD / production` while a topology run is in
  progress.**

One run:

1. The configuration step merges as its own pull request. Its release build's summary names the
   snapshot's artifact ID, and the CD run it dispatches publishes `staging-receipt-<run>-<attempt>`
   in that run's artifacts.
2. The owner dispatches `Production topology` on `main` with that `artifact_id`, that receipt's
   artifact ID as `staging_receipt_id`, and `apply` and `show_diff` left `false`. The `select` job
   refuses while a `CD / production` job is running, then verifies the snapshot and the receipt
   (`verify-staged-receipt.rb`) before any prompt appears.
3. After the approval, `apply-topology` repeats that verification bound to the digests `select` saw,
   logs into Pulumi, previews the program on `lifeodyssey/prod` into the job summary and stops.
4. The owner reads the preview. A run dispatched with `apply: true` previews the same way, checks for
   a promotion once more right before `pulumi up`, and applies.

**Run 0 is preview only.** The first dispatch leaves `apply` and `show_diff` false, and the owner reads
that preview before any run with `apply: true`. **If the preview shows any deletion, stop** and decide
it separately; the default preview shows deletions without printing values. The preview diffs against
the stack's recorded state and does not refresh from Cloudflare, and no saved plan binds the apply to
it: Pulumi documents update plans as experimental. The log is public, which is why `show_diff` waits
for the precondition above.

The staged configuration is three steps, each one pull request to `infra/Pulumi.prod.yaml` and one run:
`cloudflareZoneId` (DNSSEC, the `/v1/*` rate limit and HSTS, all zone-wide), then `webDomain` with
`wwwDomain` (the apex CAA records; `wwwDomain` is read only once the flag flips), then
`webRoutesEnabled`, the launch. Email Routing and Email Sending for the support address ride on the
first; the comment in `infra/Pulumi.prod.yaml` lists their keys and the owner's steps. Mail reaches
the owner through an intake Worker deployed from elsewhere: the owner turns on
`supportMailRoutingEnabled` only after that Worker is deployed and its destination mailbox is
verified, and the destination mailbox is never registered or stored here.

Answering as the support address uses Cloudflare's SMTP relay, and only its `smtp.mx.cloudflare.net`
port 465 with implicit TLS; port 587 with STARTTLS does not work. Add the address as a "send mail as"
identity in the mail client only after incoming mail to it works, because the client first sends a
verification mail to that address. The SMTP token is created by hand in the Cloudflare dashboard by
the owner, with the single permission Email Sending: Edit and an expiry date. It is not in Pulumi, not
in this repository, and not handled by any agent.

Before the launch the owner checks,
with Cloudflare access, that production's `animichi-web` and `animichi` Worker scripts exist and what they serve: the launch binds
the apex to them and this workflow never deploys them. No promotion has succeeded, but a failed one
may have published them, because publication comes before its smoke.

A `CD / production` job waiting at its approval prompt or pending behind the `cd-production` group
does not stop a topology run: neither can run until the owner approves it, and a pending job, once
the group frees, stops at the prompt first. There is usually one of each, the promotion parked at the
prompt holding the group and the latest merge's promotion queued behind it. If a `CD / production`
job is running or queued at dispatch (`in_progress`, `queued` or `requested`), `select` must fail and
name it; if `select` passes then, the check is not reading the runs, and the owner rejects the
topology run's prompt. The reverse is not enforced: `cd.yml` is unchanged and does not check for a
topology run, so don't approve a `CD / production` while one is in progress. Three more things stand
against that overlap: the two prompts have different names; Pulumi Cloud lets only one update hold a
stack at a time, so the later topology update fails rather than interleaving; and today a promotion
stops at its first step, because the production migrator URL is absent.

Rollback is a revert of the key, which needs a new snapshot, its staging receipt and another approved
run, or a dispatch of an older snapshot that still has an unexpired staging receipt. Both paths need a
snapshot with a staging receipt, and both artifacts expire after 14 days. **Accepted risk: a red
staging leaves no rollback path.** Browsers keep the HSTS header for its `max-age` (180 days in
`infra/src/hardening.ts`). For DNSSEC, the usual order is to remove the registrar's DS record before
signing stops; this repository has not verified that step.

### Activation evidence required for #1564

The repository candidate is not platform readiness. Before enabling the new builder/controller:

- Bootstrap #1575's read-only migrator endpoint through authorized CD on each target environment;
  observe a signed read-only response and wrong-environment refusal. Verify apply-lock revalidation.
- Complete runtime-secret/foundation provisioning, approved production baseline cutover and
  production hostname/routing readiness. While the committed production topology leaves apex
  activation off, the production smoke has no origin to probe and records `domain-closed`.
- Run real harmless cross-run artifact/digest substitution probes, concurrent environment lock
  and approval probes, and record per-environment Worker/schema/smoke identities plus the expected
  empty container observation.

No local test or dry run substitutes for these observations, and none authorizes local deployment,
production approval, secret mutation or baseline reset.

### Pulumi state, encryption, and CI identity (#1077, #1078, #1367)

Both Pulumi projects — `seichijunrei-infra` (`infra/`) and `animichi-neon-secrets`
(`infra/database-access/`) — keep their state and their `secure:` encryption in **Pulumi Cloud**,
organization `lifeodyssey`. `backend.url` in each `Pulumi.yaml` is the source of truth for that.

CI obtains short-lived Pulumi credentials through native GitHub OIDC, then opens ESC configuration.
It does not read repository/environment GitHub secrets. The selected controller uses these mappings:

| Responsibility | GitHub environment | ESC environment | Pulumi stacks |
| --- | --- | --- | --- |
| Staging chain | `staging` | `lifeodyssey/animichi/staging` | `lifeodyssey/staging` in both projects |
| Production chain | `production` | `lifeodyssey/animichi/prod` | `lifeodyssey/prod` in both projects |
| Production topology run | `production` | `lifeodyssey/animichi/prod` | `lifeodyssey/prod` in `seichijunrei-infra` only |
| Catalog first fill | `production` | `lifeodyssey/animichi/prod` | `lifeodyssey/prod` in `animichi-neon-secrets` only |
| Egress service deploy | `production` | `lifeodyssey/animichi/egress` | none |

`pulumi/auth-actions` retains the existing personal token type and `scope: user:lifeodyssey`.
That account model does not prove per-role authorization. #1565 requires provider-side boundaries
and actual sibling-environment denial; neither an ESC export list nor a shell wrapper supplies them.

Deployment exports the Cloudflare credential for native Wrangler and Pulumi. Staging additionally
exports its Access service-token pair for smoke. No job exports `NEON_API_KEY`: the staging rebuild
step alone reads it, from the ESC step's own output (`steps.esc.outputs.NEON_API_KEY`), and
production never does. The Neon provider reads its encrypted stack configuration. Runtime values
belong in Secrets Store through Pulumi, subject to #1370's required provisioning, and must not be
copied into artifact or job outputs.

Each ESC opening is followed by a nonempty-value check because the action otherwise only warns.
The action installs no Pulumi CLI; `pulumi/actions` installs the version `.pulumi.version` pins.
`CLOUDFLARE_ACCOUNT_ID` is a repository variable, not a secret.

Applies stay organization-qualified and use the sealed foundation sources/dependencies.
`PULUMI_BACKEND_URL`, passphrase and R2 state keys are absent from the delivery lane. The old state
migration below is historical owner work and is not a step of selected-artifact deployment.

#### One-time migration (owner, once per stack)

This section is a historical record: the GitHub copies of the four values it needs —
`PULUMI_BACKEND_URL`, `PULUMI_CONFIG_PASSPHRASE`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` —
were deleted on 2026-11-23 (`docs/ops/secrets.md`).

Agents do not run this — it needs the passphrase and an interactive Pulumi Cloud login. Run it once
per stack, from the project directory, with the campaign paused (no `main` push mid-flight).

Stacks to move: `seichijunrei-infra/staging`, `seichijunrei-infra/prod`,
`animichi-neon-secrets/staging`, `animichi-neon-secrets/prod`.

```bash
cd infra                     # or: cd infra/database-access

# 1. Export from the retiring R2 backend, using the passphrase that still owns the ciphertext.
#    The explicit `pulumi login` matters: after you have done step 2 for an earlier stack, the
#    CLI's stored login points at Pulumi Cloud, and this is what re-points it at R2. It is also
#    exactly what the retired CD code did before every apply.
#    The two secret values are read with `read -r -s` instead of being typed into an `export`:
#    an inline assignment lands the value in the shell history file and, briefly, in the process
#    list. `-s` also keeps it off the terminal. Reading them from a mode-600 file works too.
export PULUMI_BACKEND_URL='<the retiring s3:// R2 backend URL>'
export AWS_ACCESS_KEY_ID='<R2 state key id>'
export AWS_DEFAULT_REGION=auto
read -r -s -p 'Pulumi config passphrase: ' PULUMI_CONFIG_PASSPHRASE && echo
read -r -s -p 'R2 state secret: ' AWS_SECRET_ACCESS_KEY && echo
export PULUMI_CONFIG_PASSPHRASE AWS_SECRET_ACCESS_KEY
pulumi login "$PULUMI_BACKEND_URL"
pulumi stack select <stack>
pulumi stack export --file "/tmp/$(basename "$PWD")-<stack>.json"   # no --show-secrets, ever

# 2. Log into Pulumi Cloud and create the destination stack under the org. PULUMI_BACKEND_URL
#    must be unset first: it takes precedence over both the stored login and Pulumi.yaml's
#    backend.url (measured on Pulumi 3.255.0, the version .pulumi.version pins).
unset PULUMI_BACKEND_URL AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION
pulumi login                                        # https://api.pulumi.com
pulumi stack init lifeodyssey/<stack>

# 3. Import the checkpoint, then re-encrypt the stack's `secure:` values under Pulumi Cloud's
#    provider. change-secrets-provider needs the OLD passphrase to read the existing ciphertext,
#    so keep PULUMI_CONFIG_PASSPHRASE exported until this command has succeeded.
pulumi stack import --file "/tmp/$(basename "$PWD")-<stack>.json" --stack lifeodyssey/<stack>
pulumi stack change-secrets-provider default --stack lifeodyssey/<stack>
unset PULUMI_CONFIG_PASSPHRASE

# 4. Verify: a clean preview against Pulumi Cloud with no passphrase in the environment.
pulumi preview --stack lifeodyssey/<stack>
```

Step 3 rewrites `Pulumi.<stack>.yaml` in the working tree — the `encryptionsalt` line disappears and
each `secure:` value is replaced by Pulumi Cloud ciphertext. Commit those four files as a normal
reviewed change. `infra/database-access/Pulumi.prod.yaml` has no encrypted material today, so its
`change-secrets-provider` is a no-op; run it anyway so all four stacks end on the same provider.

Until every stack was imported, the rollback path was the old one: re-point `PULUMI_BACKEND_URL`
at R2 and restore the export taken in step 1. After the cutover, rollback is Pulumi Cloud history.
On 2026-11-23 the owner had the GitHub secrets deleted, all but five GitHub copies of four vendor
runtime keys that no workflow reads. Deleting `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` closed
this rollback window for good, and the owner accepted that; `docs/ops/secrets.md` records which
copies remain and why.

## Staging access (Cloudflare Access, D3 #1369)

Staging runs the same app as production, **anonymous access included**, so nothing of its own
keeps strangers out. Production is open to the public; staging is not, and Cloudflare Access is
its login: humans sign in against an
identity policy, automation presents a **service token**, and both are decided by Cloudflare
before a request reaches the Worker.

`infra/src/staging-access.ts` declares both tokens, the application and both policies on the
staging stack, and reads — never declares — the account's identity provider:

- one `ZeroTrustAccessApplication` (`type: "self_hosted"`, `sessionDuration: "24h"`,
  `appLauncherVisible: false`) whose `destinations` are the three hostnames staging answers on:
  `staging.animichi.com` and the `animichi-staging` / `animichi-web-staging` workers.dev
  origins. All three, because CD's smoke probe deliberately uses the workers.dev origins —
  GitHub-runner IPs get a managed challenge at the zone front door — and a staging surface CI
  can reach that Access cannot see is the hole (#539) this closes;
- a `non_identity` (**Service Auth**) policy including both service tokens, first in precedence.
  Service Auth is the only decision that answers a service token; under a plain `allow` the CD
  probe is redirected to an identity provider and reads the login page as a broken deploy;
- an `allow` policy with one include rule per address in the `stagingAccessAllowedEmails` stack
  config (`infra/Pulumi.staging.yaml`) — each entry encrypted, because the addresses are private
  and this repository is public. An empty list is refused at build time: it would be a door no
  human can open;
- the account's `onetimepin` identity provider, **read and named** on the application as its
  only `allowedIdps` entry — `infra/src/access-identity-provider.ts` looks it up with the
  `getZeroTrustAccessIdentityProviders` data source and refuses to build unless the account
  reports exactly one. **The human login path is therefore an emailed one-time PIN** to an
  address in the allowlist — no password, no third-party app registration. It is named rather
  than defaulted because `allowedIdps` left out means "all IdPs configured in your account",
  which would widen who is offered a login box the day the account grows a provider.
  **It is an ACCOUNT-level object that this stack references and does not own.** Cloudflare
  allows exactly one One-time PIN provider per account and this account already had one, made
  for another project's Access application: the earlier revision that declared it here was
  answered `POST /accounts/{id}/access/identity_providers 409 Conflict` in `stage-foundation`.
  What justified that declaration was a read answering `[]` on 2026-09-08 — the response
  Cloudflare gives (`200`, never `403`) to a token lacking *Access: Organizations, Identity
  Providers, and Groups Read*, indistinguishable from an account with no login methods. **If the
  apply now fails saying the account reports no `onetimepin` provider, check that permission on
  the Cloudflare API token before creating anything**; if it genuinely has none, create the
  One-time PIN login method once under Zero Trust → Settings → Authentication;
- separate `ZeroTrustAccessServiceToken` resources for CI and the service principal (duration
  `8760h` each). Existing callers use the token named `animichi-staging-ci` in Cloudflare.
  Its two CI stack outputs and their staging ESC mappings are listed below.

| Stack output | ESC key in `lifeodyssey/animichi/staging` | Request header |
|---|---|---|
| `stagingAccessClientId` | `CF_ACCESS_CLIENT_ID` (`environmentVariables`) | `CF-Access-Client-Id` |
| `stagingAccessClientSecret` | `CF_ACCESS_CLIENT_SECRET` (`environmentVariables`) | `CF-Access-Client-Secret` |

Staging ESC imports the two CI outputs through its `pulumi-stacks` provider. Renaming either
output silently empties its ESC key. The Cloudflare token `animichi-staging-service-principal`
provides `stagingServicePrincipalClientId` and `stagingServicePrincipalClientSecret`. After
deployment the owner maps this pair separately in staging ESC, leaving the CI mappings intact.
`infra/topology-staging-access.test.ts` pins all four names.

Each token expires independently after one year. See [the secrets inventory](./secrets.md)
for expiry checks and renewal. `infra/topology-prod.test.ts` confirms production has no
Access application, policies, tokens or credentials.

The following callers send the CI pair when both variables are set and refuse when exactly one
is set. They include the CD smoke probe (`.github/scripts/staging-smoke-check.sh`), the CD probe of catalog's first
database request (`.github/scripts/catalog-first-request.sh`, which runs only in CD and so also
refuses when neither is set), the Playwright suite
(`e2e/playwright.config.ts`, `use.extraHTTPHeaders`), the staging lanes
(`workers/api/api-test/lane-origin.ts`). The retired HTTP Eval launcher no longer uses this door;
the native Eval task runs in process. The names and the refusal live once, in
`packages/contract/src/access-service-token.ts`. Access answers a
request carrying one header exactly as it answers one carrying neither — a 302 to the login page
— so a half-declared token would surface as "the app is broken", which is why it fails closed by
name instead.

**Enforcement is eventually consistent.** An Access application starts refusing traffic a minute
or two after the apply, not at the apply. On the run that first creates it, the foundation apply
and `staging smoke` are minutes apart in the same job, so that smoke can pass without ever having
been checked — the evidence that the door is live is the NEXT push's smoke, plus a `curl` with no
headers answering 302 or 403.

**What this replaced.** A WAF custom rule blocking traffic without an allowlisted source IP, the
`animichi_staging` cookie or the `x-staging-key` header, plus a hand-written OIDC exchange in the
edge Worker. Both are deleted (#1369): `infra/src/staging.ts`'s ruleset,
`workers/api/src/staging-gate/**`, `scripts/setup-staging-gate.sh`, `e2e/global-setup.ts` and the
`stagingGate*` / `stagingAllowedIps` stack config. The `STAGING_GATE_TOKEN` GitHub secret outlived
them on the `staging` environment until its deletion on 2026-11-23. A WAF rule can only see
hostnames on the zone, and its credential was a static string that had to stay in sync across a
stack config and a GitHub secret. `infra/src/staging.ts` keeps only
`staging-http-config-settings`, which turns the Browser Integrity Check and the security-level
challenge off for the staging hostname so CI is not challenged ahead of Access.

**Locally.** Read the values from ESC rather than a file:

```sh
esc env open lifeodyssey/animichi/staging environmentVariables.CF_ACCESS_CLIENT_ID --format string
esc env open lifeodyssey/animichi/staging environmentVariables.CF_ACCESS_CLIENT_SECRET --format string
```

`open` and not `get`: `get` prints the environment's *definition*, which for these two keys is
the `pulumi-stacks` import expression rather than the resolved value (and, for a static secret,
ciphertext unless `--show-secrets` is passed). So
`esc env get lifeodyssey/animichi/staging environmentVariables` is what to run when you only need
to see that the two keys are declared and where they come from — it shows the import expression,
never the token.

A browser needs no variables at all: open `https://staging.animichi.com/`, enter an address in
`stagingAccessAllowedEmails`, paste the one-time PIN Cloudflare emails to it, and the session
lasts 24 hours.

## WAF and Edge Hardening

Manual Cloudflare dashboard steps live in `docs/ops/cloudflare-hardening.md`.
That runbook covers:

- `/v1/*` rate limiting
- coarse prompt-injection WAF filters
- rollback steps for over-blocking rules
- the future AI Gateway insertion point

The edge's layered rate-limit rollback procedure (native vs durable tiers, and
the rate-policy decision table) is `docs/ops/rate-limit-rollback.md`; it belongs
next to any `/v1/*`-rate-limiting incident run.

## AI Gateway Insertion Path

If AI Gateway is enabled later, it belongs between the edge Worker's model calls and the upstream
model provider. It does not belong in the browser.

Planned env design:

- `CLOUDFLARE_AI_GATEWAY_URL` as an optional edge Worker var

Important: this is a documentation target only right now. Before enabling it, the native model
composition (`workers/api/src/agent/host/native-models.ts`) must support a provider base-URL
override through configuration rather than assuming the provider default.

## Rollback

Rollback is incident recovery, not a second deployment path. There is no rollback workflow: the
hand-written one was deleted with #1364 because Cloudflare already keeps every published version.
Recovery is `wrangler rollback`, run by the owner from a laptop, against one Worker at a time. No
workflow and no agent runs it — `CD` only ever moves forward (spec §二).

### The five Workers, by environment

| unit | staging Worker | production Worker |
|---|---|---|
| catalog | `catalog-staging` | `catalog` |
| users | `users-staging` | `users` |
| migrator | `migrator-staging` | added by #1365 (`workers/migrator/wrangler.toml` has no `[env.production]` before it) |
| api | `animichi-staging` | `animichi` |
| web (SSR) | `animichi-web-staging` | `animichi-web` |

The names are `[env.<stage>].name` in `workers/catalog/wrangler.toml`, `workers/users/wrangler.toml`,
`workers/migrator/wrangler.toml`, `workers/api/wrangler.toml` and `apps/web/wrangler.jsonc`.
`wrangler rollback` addresses the deployed Worker by name, so always pass `--name` rather than
relying on a config file and `--env`.

### 1. Find the version

```sh
pnpm exec wrangler versions list --name <worker>
```

It prints the **10 most recent** versions with their `Version ID`, `Created`, and `Tag`. From #1364
on, every `CD` deploy tags the version it publishes `sha-<sha>`, so the tag is the commit the
version was built from: pick the last version whose tag is a commit you trust. Versions published
before that card carry `Tag: -` and are only identifiable by timestamp.

The rollback window is wider than the listing. Cloudflare: "You can only roll back to the 100 most
recently published versions", and "When using Wrangler in interactive mode, you can select from up
to 100 recent versions"
([rollbacks](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/)).
So for anything older than the 10 the CLI prints, run `wrangler rollback --name <worker>` with no
version id and pick from the interactive list, or read the ids off **Workers & Pages → your Worker →
Deployments** in the dashboard. The listing window slides with every deploy — measured on
`catalog-staging` on 2026-09-07, one new deploy moved the earliest listable version from
`2026-09-06T15:40:27Z` to `2026-09-06T18:54:36Z` — so "not in `versions list`" does not mean "cannot
roll back to".

### 2. Roll back

```sh
pnpm exec wrangler rollback <version-id> --name <worker> -y --message "<why>"
```

`--message` is the incident record; wrangler's prompt caps it at 120 characters ("Please provide an
optional message for this rollback (120 characters max)"). The Cloudflare docs say that specifying it
skips both the confirmation and the message prompt, and they do not list `-y` among `rollback`'s
options at all — wrangler 4.114.0 nonetheless accepts `-y, --yes` (`wrangler rollback --help`). What
the drill below actually captured, with `-y --message` on both runs: the message prompt still printed
once, on the roll-back run, and resolved itself ("Using default value in non-interactive context:
…"); the confirmation prompt still printed once, on the roll-forward run, and the command completed
without waiting. Pass both flags — between the two of them nothing in either run needed a terminal.
Omitting `<version-id>` rolls back to "the version uploaded before the latest version"
([wrangler](https://developers.cloudflare.com/workers/wrangler/commands/workers/#rollback)), which is
the usual incident case, but naming the id is what makes the step reviewable afterwards.

### 3. Verify

```sh
pnpm exec wrangler deployments list --name <worker>
```

The newest entry is last: it carries your `--message` and `(100%) <version-id>`. A rollback creates a
new **deployment**, not a new version — `versions list` is byte-for-byte unchanged after one, so
never verify a rollback with `versions list` alone.

Then check health on a route that actually exists for that Worker:

- edge: `https://animichi-staging.zhenjiazhou0127.workers.dev/healthz` — the same URL `CD`'s
  `staging smoke` step probes.
- web: `https://animichi-web-staging.zhenjiazhou0127.workers.dev/` — the SSR shell, that step's
  second probe.
- migrator: `GET $MIGRATOR_STAGING_URL/healthz` (the workflow variable of that name). It answers
  `{status, service, env, prismaTarget}` from the native contract carried by
  `workers/migrator/src/create-app.ts`.
- Staging catalog and users have **no public host**. Both configs set `workers_dev = false` and are reached only
  through the edge's service bindings. Verify them with `deployments list` plus a request through the
  edge (`/catalog/public/anime-overview/:id` for catalog, an authenticated `/v1/users/*` call for
  users). A probe of `catalog-staging.<subdomain>.workers.dev/healthz` returns 404 no matter which
  version is deployed; that 404 is the absent host, not a failed rollback.

### 4. Roll forward

The same command with the newer version id. There is no separate "undo": rolling forward is a
rollback to a later version, and it appends another deployment with its own message.

### What a rollback does and does not restore

A version "captures the complete state of your Worker at a point in time: its bundled code, static
assets, bindings, and compatibility settings"
([versions & deployments](https://developers.cloudflare.com/workers/versions-and-deployments/)), so
the target version's binding declarations return with its code. What does not return is the state
behind them: "Resources connected to your Worker will not be changed during a rollback", and "State
changes for associated storage resources such as KV, R2, Durable Objects, and D1 are not tracked with
versions". Concretely, a rollback does not:

- reverse an applied Neon migration — schema promotion precedes consumers, which is why
  expand/contract is mandatory (see "Migration promotion" above);
- undo a Durable Object class lifecycle change. Cloudflare **refuses** the rollback outright when a
  DO class lifecycle change (via exports or the legacy `migrations` array) happened between the
  active version and the target, or when the target has a binding to an R2 bucket, KV namespace, or
  queue that no longer exists. Plan a code fix forward for those, not a rollback;
- restore Pulumi state (see the Pulumi paragraph below);
- rewind a secret. Values behind Secrets Store bindings are read live, and the version records only
  the binding. "`wrangler secret put` creates a new version of the Worker and deploys it immediately"
  ([secrets](https://developers.cloudflare.com/workers/configuration/secrets/)), so a rotation is
  itself a version; what a rollback across one does to the value is not documented and has not been
  exercised here.

Honest limit on the binding claim: it is Cloudflare's documentation, not our measurement. On
2026-09-07 the two most recent `catalog-staging` versions bound the same two Secrets Store entries
(`CATALOG_ADMIN_TOKEN`, `CATALOG_DATABASE_URL`) and the same two R2 buckets, and the last three
`animichi-web-staging` versions carried identical `APP_ENV` / `RUNTIME_CONFIG` vars — no deploy in
the window changed a binding, so a rollback *across* a binding change is still unexercised here
(spec §七 #15).

### Drill: 2026-09-07, `catalog-staging`

`catalog-staging` was serving `33fe9323-2261-466f-be22-2a66efa2ce57` (published 12:55:52Z by `CD`).

1. `wrangler rollback d4e2e9d7-2d2e-4dd7-9b26-90d0877dcfbf --name catalog-staging -y --message "C4
   drill: roll back one version"` → deployment at 14:36:35Z, `(100%) d4e2e9d7…`, message recorded.
2. `wrangler deployments list --name catalog-staging` → newest entry is that deployment;
   `versions list` still returned the same 10 versions.
3. Roll forward with the same command and `33fe9323-2261-466f-be22-2a66efa2ce57` → `SUCCESS Worker
   Version 33fe9323… has been deployed to 100% of traffic`, deployment at 14:37:02Z with message
   "C4 drill: roll forward".

Elapsed: 27 seconds from rollback to roll-forward. The drill also produced the 404 caveat above — the
health probe used, `catalog-staging.zhenjiazhou0127.workers.dev/healthz`, 404s in both states because
staging catalog has no public host, which is why this runbook names the edge and web URLs instead.

### After any recovery

Release artifacts are retained for 14 days. If the selected artifact has expired, land a reviewed
revert on `main` and let `release-build.yml` publish a new immutable artifact, which dispatches `CD`
for itself; promote that run through the production approval. Revert the bad change on `main` so the
next release restores trunk state — a rolled-back Worker is behind `main` until you do.

For Pulumi, inspect the failed update in Pulumi Cloud's stack history and roll back from there: read
the last-good version number out of `pulumi stack history`, then `pulumi stack export --version
<version> --file state.json` and `pulumi stack import --file state.json`. A bare `pulumi stack
export` writes the *latest* checkpoint, which after a failed update is the broken one, so the version
is not optional. Follow the import with a reviewed reconciliation — the pre-apply R2 export is
retired (#1077). Never place a state export in a public GitHub artifact.

`CD`'s own `Smoke the release` step does not run on a recovery, so the owner must manually check health and the
affected user journey after one.

## Known Limitations

- default session storage is in-memory unless a distributed backend is introduced later
- OpenTelemetry exporters are opt-in and disabled by default
- AI Gateway is documented but not yet wired in backend provider configuration
- Release identity is the selected native artifact ID and `artifact-digest`, bound to its repository,
  build run and source SHA; the artifact name is a label. Before deployment credentials, the current
  accepted-main controller verifies the official download digest, sealed manifest, file hashes and
  complete source closure. Staging and production consume that same ID/digest and record their own
  script-scoped runtime identities. Health metadata supports diagnosis; it does not replace these checks.

The pre-2026-07 feat/ssr-cloudflare post-deploy notes are history: [`docs/archive/ops/2026-05-ssr-cloudflare-post-deploy-notes.md`](../archive/ops/2026-05-ssr-cloudflare-post-deploy-notes.md).

## Neon topology

See [neon-env-topology.md](./neon-env-topology.md) (N3 / #859).
