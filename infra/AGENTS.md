# infra — AGENTS.md

Pulumi TypeScript IaC for Cloudflare R2 and optional Worker route topology. Worker code and deploy
bindings remain in Wrangler; route ownership stays here. Root guide: `../AGENTS.md`.

## Commands (from `infra/`)

- `pnpm test` — the topology tests (`topology-*.test.ts`), then `test:neon-auth-parity`
  (`packages/contract/test/neon-auth.test.ts`, which pins this package's JWKS address derivation
  and binds its issuer copy to the contract's; pnpm selects `infra` for none of the contract's
  changes, so the test must run here too), then `test:program-load`: the
  credential-free Pulumi program load (`../scripts/local-gates/infra-check.sh`), which is the only
  check that catches a loader/compiler incompatibility `tsc --noEmit` cannot see. It needs the
  Pulumi CLI and touches no cloud credentials.
- `pnpm run typecheck` — `tsc --noEmit` for the program, for `tsconfig.test.json`, and for the
  `database-access` program (`database-access/typecheck.sh`, #1947): the script materializes
  that program's release-time-generated Neon SDK (`pulumi install` against a throwaway
  `file://` backend, then the frozen install that links `file:sdks/neon`) so the typecheck
  resolves the real generated types, and compiles it with this package's TypeScript 7 — the
  compiler whose removal of `moduleResolution: node10` is why `database-access/tsconfig.json`
  now resolves `bundler` like the rest of the package. The package still has **no** `lint`
  script; adding one is its own outcome, not a script alias.
- `pulumi preview --stack lifeodyssey/staging` — preview against `Pulumi.staging.yaml`.
- `pulumi preview --stack lifeodyssey/prod` — preview against `Pulumi.prod.yaml`.
- `pulumi up --stack lifeodyssey/staging` — apply the staging stack; normal delivery runs this through CI.
- Production apply is CI-only, after the GitHub `production` environment approval: `cd.yml`'s full
  promotion runs Pulumi `up` with stack `prod` for both programs, and the owner-dispatched
  `production-topology.yml` runs it for this program alone (ADR 0010).

## Conventions

- State and `secure:` encryption live in **Pulumi Cloud**, org `lifeodyssey`, declared by `backend.url`
  in each `Pulumi.yaml` (#1077). CI logs in with `pulumi/auth-actions` (GitHub OIDC → short-lived
  personal Pulumi access token scoped to `user:lifeodyssey`, exported as `PULUMI_ACCESS_TOKEN` for
  that job only); no long-lived Pulumi access token, backend URL, R2 state key pair, or config
  passphrase is stored in GitHub secrets.
  Applies are org-qualified: `pulumi up --stack lifeodyssey/<stack>`.
  The one exception is `scripts/local-gates/infra-check.sh`, whose credential-free program-load
  preflight sets `PULUMI_BACKEND_URL` to a throwaway `file://` backend and never reads real state —
  that env var takes precedence over `backend.url` (measured on the pinned Pulumi 3.255.0).
- `Pulumi.yaml` defines the project; `Pulumi.staging.yaml` and `Pulumi.prod.yaml` hold per-environment
  config. Secrets remain encrypted `secure:` values or CI/ESC inputs.
- `index.ts` derives names from `pulumi.getStack()`; prod uses stable names, other stacks suffix
  resource names.
- Routes belong to Pulumi; Worker implementation and service bindings belong to Wrangler.

## Key files + entrypoints

- `index.ts` — the R2 buckets (catalog media, map tiles, docs assets, catalog snapshots), flag-gated web Custom Domains, edge routes, www redirect, the staging per-host WAF config override, and the Neon Auth staging declarations (JWKS/issuer derivation + QA login, AUTH-2 #950).
- `database-access/` — the migrator role, per-service DSNs, runtime-role passwords, and Auth access material (the three runtime roles' DDL moved to the migrator's SQL step in #1915). Its Pulumi project name remains the stable persisted state identity until an explicit cross-project stack migration. Its Neon provider SDK is generated at release time and gitignored, so the complete program needs that generated dependency; `topology-prod-database-access.test.ts` pins the prod stack's role/secret derivations from the source. `runtime-secrets.ts` uses the installed native Cloudflare SDK and has isolated resource-graph tests; five shared runtime ESC config keys are required (the keys whose authority lives outside this program — `INGEST_SIGNING_KEY` is one because the anitabi egress service in Fly verifies what catalog signs, not because a provider could not have minted it). `anonymousAccessEnabled` additionally provisions the environment's Turnstile secret and durable identity seed, but neither is ESC config any more: the staging stack adopts the account's single `cloudflare.TurnstileWidget` through its import identity, any other stack reads it through the `getTurnstileWidget` data source, and the identity seed is a `random.RandomPassword` — the flag must still match the Worker. The widget's public site key is not a secret: it stays committed in `apps/web/wrangler.jsonc` as the adopted widget's own site key. Staging's first Store cutover permits the owner-authorized identity reset documented in the secrets runbook.
- `database-access/logfire-export.ts` · `database-access/observability-destinations.ts` — the
  Workers Observability destinations to Logfire (traces, logs), two per export stack
  (`animichi-<stack>-logfire-{traces,logs}`), upserted through Cloudflare's REST
  API inside this program's `pulumi up`, because no provider models them (ADR 0008 bucket C; the module
  names the gap). Behind the default-off `logfireExportEnabled` switch, read on the `staging` and
  `prod` stacks only — any other stack declares nothing even with the switch set —
  which then requires `logfireRegion` (`us` or `eu`); off, the program declares nothing and sends
  nothing. Each destination is a component whose output is the list-then-create-or-update result, so
  the engine waits for it and a refusal fails the apply; a preview sends nothing, and nothing of either
  token reaches state. Errors carry Cloudflare's messages with every credential redacted, never a
  response body: the response holds the destination's headers.
- `src/web-routes.ts` — the edge Worker's zone route table (the hostname plus `/v1/*`,
  `/catalog/public/*`, `/img/*`, `/tiles/*`, `/healthz`), the legacy-domain redirects and the www
  redirect. `topology-edge-route-coverage.test.ts` cross-checks every path `apps/web` resolves
  through the edge against this table, derived from the contract declarations the edge reads
  (`packages/contract/src/public-catalog.ts` and friends) — a path the web resolves that the table
  does not declare fails there, which is how #1691 shipped a `/catalog/public/*` route the record
  had always assumed.
- `src/staging-access.ts` — the whole staging front door (D3 #1369): one
  `ZeroTrustAccessApplication` over `stagingDomain` plus the two `animichi-*-staging`
  workers.dev origins, a `non_identity` (Service Auth) policy admitting `animichi-staging-ci` and
  `animichi-staging-service-principal` with separate output pairs, an `allow` policy built from the
  `stagingAccessAllowedEmails` stack config, the account's `onetimepin`
  identity provider that policy's humans sign in through (an **account-level** object this stack
  reads and never creates — `src/access-identity-provider.ts` selects it from the
  `getZeroTrustAccessIdentityProviders` data source and refuses ≠1; declaring it is a `409
  Conflict`, since Cloudflare allows one per account and another Access app already made it),
  and the two CI stack outputs the ESC environment
  imports through its `pulumi-stacks` provider: `stagingAccessClientId` → `CF_ACCESS_CLIENT_ID`
  and `stagingAccessClientSecret` → `CF_ACCESS_CLIENT_SECRET` under `environmentVariables` of
  `lifeodyssey/animichi/staging`. **The output names are the wiring contract** — ESC resolves
  them by name and imports an unresolvable one as empty, so a rename locks every automated
  caller out with no red anywhere; `topology-staging-access.test.ts` pins both, along with the
  hostname list and both policies. Staging only: production has a real login, and
  `topology-prod.test.ts` pins that no application, policy or token is built there.
- `src/support-mail.ts` — production's Email Routing and Email Sending for the published support
  address. Routing hands its mail to an intake Worker named in `supportMailWorker`, behind the
  default-off `supportMailRoutingEnabled` switch the owner turns on once that Worker is deployed and
  its destination mailbox verified; there is no direct-forward path and no mailbox here (another
  stack owns it). Sending is `EmailSendingSubdomain` on the apex with `previewEnabled: false`. Neither
  declares the MX/SPF/DKIM/`cf-bounce` records: Cloudflare writes and locks them. Prod only, because
  both are zone-wide.
- `src/neon-auth.ts` — pure Neon Auth derivation (JWKS URL ↔ issuer base URL, env-var names).
  `jwksUrlFromAuthBaseUrl` is the JWKS address's one definition: only the two Pulumi programs
  derive the address, and `database-access/store-secrets.ts` imports it from here.
  `issuerFromJwksUrl` is a copy of `packages/contract/src/neon-auth.ts`, the one the API Worker
  imports, kept because the sealed foundation carries `infra/` alone.
  `packages/contract/test/neon-auth.test.ts` pins both to literal outputs, the issuer beside the
  contract's; `topology-neon-auth.test.ts` pins the env-var names.
- `Pulumi.yaml` — project metadata and base encrypted config.
- `Pulumi.staging.yaml` · `Pulumi.prod.yaml` — live environment stacks.
- `../.github/workflows/cd.yml` — the delivery path: one build, one artifact, five ordered
  staging stages, production approval. Both Pulumi programs are applied from the sealed
  `release/foundation/` tree it carries, never from a fresh checkout.
- `../.github/workflows/production-topology.yml` — the owner-dispatched topology-only production run
  (`docs/adr/0010-production-topology-without-promotion.md`): this program alone, from the same
  sealed tree, previewed into the job summary and applied only with `apply: true`; run 0 is preview
  only, and a preview that shows a deletion stops the work.
- `../docs/ops/deployment.md` — environment and approval runbook.

## Pitfalls

- Never run a production apply outside CI. There are two paths, `cd.yml`'s full promotion and the
  topology-only `production-topology.yml`; each needs the snapshot's staging receipt, and each
  `production` environment approval is the mandatory human gate. Only the owner dispatches the
  topology run.
- `webRoutesEnabled` defaults false. **Flipping it publishes the site**, and does so atomically on
  purpose: the Custom Domain and the narrowed `/v1/*`, `/catalog/public/*`, `/img/*`, `/tiles/*`,
  `/healthz` edge routes appear
  together. Splitting them is the bug this gate exists to prevent — a hostname that resolves before
  its routes are narrowed answers a browser navigation with the edge Worker's JSON 404. Every stack
  gets the same Custom-Domain-plus-five-routes shape (staging included: `apps/web` calls `/v1/*` and
  `/catalog/public/*` relative to its own origin, so a staging hostname pointed wholly at the web
  Worker has no chat and no anime page).
  Prod additionally gets the www placeholder and redirect, and so requires `wwwDomain` on top of
  `cloudflareZoneId` + `webDomain`; other stacks require `cloudflareZoneId` + `stagingDomain`.
  Do not flip it as routine cleanup.
- **Access enforces the moment its policy exists, and it is eventually consistent.** The
  application in `src/staging-access.ts` starts refusing unauthenticated traffic a minute or
  two after the apply, not at the apply — a smoke probe on the landing run can pass without
  ever having been checked. Adding a hostname to it is therefore a lockout risk for whatever
  automation reaches that hostname without the two `CF-Access-*` headers, and removing one is
  a silent exposure nothing goes red for. `stagingAccessAllowedEmails` is refused empty for
  the same reason: an `allow` policy with no include rules is a door no human can open.
- No Hyperdrive: catalog reaches Neon over a per-request `pg` connection from
  `@prisma/orm-postgres/serverless`, which needs only a connection string that Neon's direct host
  supplies (`docs/specs/2026-09-12-prisma8-database-layer-spec.md` §4.2).
- **The pre-apply `pulumi stack export` rollback backup is retired** (#485 → #1077). Pulumi Cloud's
  own update history is the rollback record, so CD no longer copies a state snapshot into the R2
  bucket before every `pulumi up`. Nothing writes to that `rollback-backups/` prefix any more, so
  #521 (no lifecycle rule on it) stops growing; the already-accumulated objects are the owner's to
  delete when the R2 state bucket itself is retired. **Marking secrets still matters**: any sensitive
  value in `index.ts` or the stack configs MUST go through `config.requireSecret()` / `getSecret()`
  (see the `pulumi-best-practices` skill §5), never a plain `config.require()` or a literal. An
  unmarked value is stored in the clear in Pulumi Cloud state and comes out in the clear in any
  `pulumi stack export` an operator takes. Never run an export with `--show-secrets`, and never put
  a state export in a GitHub Actions artifact — this repo is public, and a public repo's artifacts
  are downloadable by any signed-in GitHub account.
