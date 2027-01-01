# Secrets inventory (Pulumi ESC + the Worker)

What every credential the delivery lane and the runtime depend on is for, who consumes it, and
what breaks if it is rotated. Started 2026-07-29 after setting `ANON_ID_SECRET` blind — the value
went in with no record anywhere of what it does.

No workflow reads a GitHub secret any more, and **no GitHub secret exists any more**. On
2026-11-23 the owner had 39 of the 44 secrets in the three GitHub secret stores — repository,
`staging`, `production` — deleted: a read-only `gh secret list` had returned 20 repository secrets,
13 on `staging` and 11 on `production` on 2026-09-23, and returned 4, none and 1 on 2026-11-23.
The remaining five copies of four vendor runtime keys (`GOOGLE_MAPS_API_KEY`, `MIMO_API_KEY`,
`ZEN_GO_API_KEY` in the repository store, `LOGFIRE_TOKEN` in the repository and `production` stores)
were read by nothing — a workflow and live source scan of `origin/main` finds zero
`secrets.<NAME>` references to them, zero real `secrets.X` references anywhere under `.github/`
(`workflow-credentials.test.rb` keeps it so), and no `secrets: inherit` — and the owner deleted
them on 2026-12-19. A read-only `gh secret list` against the repository, `staging` and
`production` stores on 2026-12-19 returns empty in all three. Every credential the delivery
lane and the runtime depend on is held by the
OIDC + Pulumi ESC homes this file describes.

Companion to [`deployment.md`](./deployment.md), which covers non-secret runtime config
(`LOG_LEVEL` and the rest of the runtime vars that never touch a GitHub secret). **Values never
appear here, in commit messages, in PR bodies, or in chat** —
see the "Handling" section at the bottom.

## This file rots by default, and nothing enforces it

The inventory needs updates whenever a secret is added, renamed, or re-scoped. The default
`GITHUB_TOKEN` cannot list repository secrets, and a standing admin token is not justified for
this check. #1373 retired the Python source-grep guard; `workflow-credentials.test.rb` still
enforces zero GitHub-secret references. Resource and binding tests validate runtime declarations.

So the discipline is human, and it is the same two rules the test asserted. Whoever adds,
renames, re-scopes, or retires a credential updates this file **in the same commit**:

- every credential-shaped name the edge Worker declares (`workers/api/wrangler.toml` vars and
  `secrets_store_secrets` bindings, typed by `workers/api/src/env.ts`; `_API_KEY` / `_TOKEN` /
  `_SECRET` suffix) appears in one of this file's two tables (Live + Referenced by nothing). The
  remaining declared vars are plain runtime config with no credential behind them and stay out of
  scope here (see `deployment.md`).
- every name in the **Live** table still has the consumer its row claims. When a secret's last
  reference is deleted, its row moves to "Referenced by nothing" rather than becoming a silent
  stale claim.

## Nothing in GitHub is read any more (#1367)

`grep -c 'secrets\.' .github/workflows/*.yml` is 0, and `workflow-credentials.test.rb` keeps it
there. The same-name override rule this section used to explain — an environment secret shadowing a
same-named repository secret — still describes how GitHub would resolve a name, but nothing asks it
to resolve one.

There are exactly three ESC environments, `lifeodyssey/animichi/staging`, `lifeodyssey/animichi/prod`
and `lifeodyssey/animichi/egress`. A job opens one: its own stage's, or `egress` for the egress deploy.
Where the four kinds of credential live now:

| Kind | Home | Reached by |
|---|---|---|
| CI-plane (`CLOUDFLARE_API_TOKEN`, `NEON_API_KEY`) | Pulumi ESC, under `environmentVariables` in `lifeodyssey/animichi/staging` and `…/prod` | the job's own GitHub OIDC identity → `pulumi/auth-actions` → `pulumi/esc-action`. The job's `environment:` is what makes its OIDC subject one the Pulumi Cloud issuer policy accepts (`deployment.md`, "Pulumi state, encryption, and CI identity") |
| Edge runtime (the active names in chain 1 below) | Target: Pulumi ESC `pulumiConfig` as `fn::secret` → Cloudflare Secrets Store; platform cutover requires the gates below | Pulumi, never CI. `pulumi/esc-action` exports `environmentVariables` and `files` only, so a value under `pulumiConfig` cannot reach a publishing job at all |
| Egress deploy (`FLY_API_TOKEN`, a Fly token limited to the egress app, and `ANITABI_EGRESS_EXPECTED_IPV4`, the address it must hold) | Pulumi ESC, under `environmentVariables` in `lifeodyssey/animichi/egress`, owner-set ([`anitabi-egress.md`](./anitabi-egress.md), "What the owner sets up once") | `egress-deploy.yml`, the same way. The token expires; an expired one fails the next deploy and nothing that is running |
| Staging Access (`CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`) | Pulumi ESC, under `environmentVariables` of the staging environment only — but nobody sets the value: the environment imports two stack outputs through its `pulumi-stacks` provider | `pulumi/esc-action` in `cd.yml`'s `smoke` job; `esc env open` locally. Full section below, because these two were never GitHub secrets and so are outside the tables' scope |

The owner pinned the Pulumi Cloud issuer policy on 2026-12-08, tightening it from
`sub: repo:lifeodyssey/animichi:*` to exactly the environment subjects the deployment jobs bind
(#1367; the security-review thread on #2178 that tracked the pin was resolved the same day, the
run's own words: "The trust rule is now tightened"). Both GitHub environments'
deployment-branch policies are restricted to `main` alone — confirmed by a read-only
`gh api repos/lifeodyssey/animichi/environments/{staging,production}/deployment-branch-policies`
on 2026-12-19, each returning exactly `main`
(`docs/adr/0006-platform-over-handwritten-ci.md`, "Identity and authorisation boundary").

`CLOUDFLARE_ACCOUNT_ID` left this file entirely: it is an account identifier, not a credential. The
repository variable `vars.CLOUDFLARE_ACCOUNT_ID` was created 2026-09-08 and is what the workflows
read; the GitHub *secret* of the same name was deleted from all three stores on 2026-11-23.

`ZEN_GO_API_KEY`'s one remaining declaration is the edge runtime's secret-marked `pulumiConfig`
reference to its ESC value; the nightly eval that read it under `environmentVariables` was deleted
with the Python agent (#1607). Provision the reference explicitly; adding the stack import alone
does not create it.

### What GitHub holds (2026-12-19): nothing

The 2026-11-23 deletion took every copy the **GitHub copies** column of "Referenced by nothing"
below marks `deleted 2026-11-23`, plus the GitHub copies of `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` (the workflows read them from ESC and from a repository variable),
`DEEPSEEK_API_KEY` (the MiMo-only runtime requires no DeepSeek key) and `LOGFIRE_TOKEN`'s
`staging` copy. The five copies that day still left — `GOOGLE_MAPS_API_KEY`, `MIMO_API_KEY` and
`ZEN_GO_API_KEY` in the repository store, `LOGFIRE_TOKEN` in the repository and `production` stores —
were the vendor runtime keys of chain 1 below, read by nothing and kept only until the owner
confirmed the production ESC environment holds them. The owner deleted them on 2026-12-19;
a read-only `gh secret list` against the repository, `staging` and `production` stores the same
day returns empty in all three. The keys'
authority is the Pulumi ESC environments. The staging environment is proven to hold them: the
staging deploy refuses an empty one, and it is green.

## Three consumption chains

A secret reaching a shared environment takes one of three shapes:

1. **Edge runtime core chain** — **CI no longer participates in this chain.** #1364 deleted
   the last upload step (`sync-edge-runtime-secrets.sh` piping a JSON object into `wrangler secret
   bulk`, and the `edge-runtime-secrets.py` allowlist it fed): no workflow uploads a runtime secret
   any more, and `cloudflare/wrangler-action`'s `secrets:` input is deliberately unused.
   The shared names — `MIMO_API_KEY`, `ZEN_GO_API_KEY`,
   `GOOGLE_MAPS_API_KEY`, `LOGFIRE_TOKEN` — are declared
   by `infra/database-access/runtime-secrets.ts` as native `cloudflare.SecretsStoreSecret`
   resources. The stack imports `animichi/staging` or `animichi/prod`, and every project-qualified
   `animichi-neon-secrets:<NAME>` config key is required and secret-marked. Missing or blank
   values fail the program; no resource is silently omitted. Staging uses the base secret names;
   production uses `_PROD` names in the shared store. `INGEST_SIGNING_KEY` is declared by the same
   program and for the same reason — the egress service in Fly holds the value and verifies what
   catalog signs — but it is `workers/catalog`'s binding, not the edge's.
   `SUPABASE_DB_URL` has no runtime
   consumer and is neither required nor read/forwarded; the sole agent DSN remains
   `AGENT_SVC_DATABASE_URL`. Removing its unused input does not authorize deleting an online copy.
   The edge's per-environment `secrets_store_secrets` bindings resolve through the existing
   `readStoreOrString` helper. Native agent startup reads `MIMO_API_KEY` and
   `AGENT_SVC_DATABASE_URL` directly from Worker bindings. Native SDK startup receives strings,
   while local `.dev.vars` strings remain valid. BYOK turns run on the caller key alone and never
   consult the server binding.
2. **Worker-only anonymous chain** — `TURNSTILE_SECRET` and `ANON_ID_SECRET` use native
   store bindings. `anonymousAccessEnabled` must match the Worker's `ANON_ACCESS_ENABLED` flag.
   When enabled, the program provisions both, and **neither is ESC config any more** (#1676):
   - `TURNSTILE_SECRET` is the `secret` output of the account's ONE Turnstile widget
     (`animichi.com (Spin)`, site key `0x4AAAAAAD-SYZJEDljOH-SB`). The **staging** stack adopts it
     through the provider's documented import identity `<account_id>/<sitekey>`
     (`cloudflare.TurnstileWidget`) with `protect: true`/`retainOnDelete: true`, so the adoption
     keeps the existing widget and its site key even through a staging destroy, rename or
     declaration removal; a stack that needs the secret without owning the widget reads the same
     widget through the `getTurnstileWidget` data source instead of importing a second copy. That
     widget's **public site key is not a secret**: it is committed web config in
     `apps/web/wrangler.jsonc` and is exactly the adopted widget's own site key, so nothing seals
     or re-derives it at deploy time.
   - `ANON_ID_SECRET` is generated (`random.RandomPassword`, 48 characters, mirroring
     `CATALOG_ADMIN_TOKEN`) instead of hand-typed. The owner authorized the first-apply rotation
     of the staging identity seed; old anonymous test cookies are replaced and their
     quota/session association does not carry over automatically.
   The identity store secret keeps native `retainOnDelete`: disabling access later must not
   DELETE the live copy. A Secrets Store secret name is unique within its store and create does
   not adopt one, so re-enabling anonymous access requires a reviewed import of the retained
   resource (its `<account_id>/<store_id>/<secret_id>` identity) or its deletion — re-declaring
   the name fails instead of rotating the seed. Staging and production both enable anonymous
   access (production since 2026-12-09), so both bind the two secrets. The edge resolves them
   before Turnstile verification and anonymous-cookie/pass signing or verification. They are
   resolved only inside the edge Worker. Disabled anonymous access does not fetch either
   secret.
3. **Plain var chain** — never a GitHub secret at all; a literal value checked into
   `wrangler.toml`'s `[vars]` (or `[env.<name>.vars]`), resolved through `workers/api/src/env.ts`.
   Reference implementation: `ANON_DAILY_COST_BUDGET_USD`.
   1. `wrangler.toml` — add the literal value under the relevant `[vars]` section(s).
   2. `workers/api/src/env.ts` — declare it on `Env` when the Worker reads it.
   3. `deployment.md`'s environment tables (not this file — nothing secret-shaped happened).

`CORS_ALLOWED_ORIGIN` has completed the chain-1 → chain-3 migration for both environments
(#1047): the value is a checked-in `[env.*.vars]` wrangler var (staging and production alike),
so it no longer has a Live row here — see its "Referenced by nothing" row below.

## Runtime cutover gates (#1370)

These declarations are a candidate, not proof of applied platform changes. Verify the required
secret-marked inputs separately for each environment before merging the foundation, then
complete these gates:

1. Provision the five shared nonempty `animichi-neon-secrets:<NAME>` vendor keys
   (`MIMO_API_KEY`, `ZEN_GO_API_KEY`, `GOOGLE_MAPS_API_KEY`, `LOGFIRE_TOKEN`, `INGEST_SIGNING_KEY`)
   as `fn::secret` from owner-approved sources; they are the only runtime secrets ESC still
   carries. Anonymous access needs no ESC value: the adopted widget supplies `TURNSTILE_SECRET`
   and the program generates `ANON_ID_SECRET` (#1676). The first apply rotates the staging
   identity seed — an owner-authorized reset, not a continuity-preserving migration. Preserve the
   eval export. Never log or check in values.
2. Preview staging: seven worker-scoped runtime resources (five owner-set keys, Turnstile,
   identity); production has the same seven. The staging preview must also show the widget as an **import**
   (`cloudflare:index/turnstileWidget:TurnstileWidget` with import id `<account_id>/<sitekey>`),
   never a create or replace — a replaced widget changes the site key committed in
   `apps/web/wrangler.jsonc`. Confirm the enablement flag matches the Worker, expected names, concealed
   values, and existing database/access resources unchanged. Missing config blocks the release.
3. CD applies foundation before the matching edge artifact; production requires its approval.
4. Pass staging health/front-door smoke and anonymous chat. Verify all seven staging binding
   names/ids before removing legacy Worker copies; retain metadata-only removal evidence.
5. Record the authorized staging MiMo invalid-key → failed turn → restored-key → successful
   turn check. Unit doubles cannot prove platform propagation or rotation.

Each native session bootstrap reads its binding from the Secrets Store, so a rotated value is
visible on the next read; only a redeploy changes what the Worker declares. Include that in live
rotation evidence.

## Live secrets

| Secret | Scope | What it is | Value lives in / read by | Rotation |
|---|---|---|---|---|
| `ZEN_GO_API_KEY` | ESC `pulumiConfig` (edge runtime) | **Production LLM gateway.** MiMo `mimo-v2.5` is routed through the zen/go gateway (`https://opencode.ai/zen/go/v1`) | Exact edge core payload → Worker binding (retained declaration) | Missing or blank blocks edge staging, production, and rollback at preflight |
| `MIMO_API_KEY` | ESC `pulumiConfig` | Direct MiMo credential used by the native agent | Exact edge core payload → Worker binding → native host model credentials | It is required even while zen/go is the default; missing or blank blocks edge staging, production, and rollback at preflight |
| `GOOGLE_MAPS_API_KEY` | ESC `pulumiConfig` | Geocoding for the retired Python agent (#1607) | Exact edge core payload → Worker binding (retained declaration; no consumer) | Missing or blank blocks edge staging, production, and rollback at preflight; an invalid value surfaces later as place-resolution failure in a local run |
| `LOGFIRE_TOKEN` | ESC `pulumiConfig`, one project per environment (`animichi-staging` / `animichi-prod`) as of 2026-07-29, replacing one shared `LOGFIRE_TOKEN_PROD`/`LOGFIRE_TOKEN_STAGING` pair that lived less than eight hours (wiring was #498) | Write token for the environment's Logfire project | Exact edge core payload → Worker binding (retained declaration). Also read as ciphertext by `infra/database-access/logfire-export.ts`, which sends it as the `Authorization` header when CD upserts the staging and production Workers Observability destinations — the export of Worker traces/logs to Logfire ([`observability-export.md`](./observability-export.md)); rotating the ESC value re-headers that environment's destinations on the next `pulumi up` | Missing or blank blocks edge staging, production, and rollback at preflight. A wrong-but-present value fails the `infra/database-access` `pulumi up` itself: both stacks' exports are on, and Cloudflare preflight-exports to Logfire with the destination's `Authorization` header before it saves one, so a token Logfire refuses fails the destination upsert |
| `INGEST_SIGNING_KEY` | ESC `pulumiConfig`, one ESC key per environment (base / `_PROD` in the shared store), owner-set | **HMAC signing key for the anitabi egress service** (`apps/anitabi-egress`, Fly). The service verifies what the caller signs and the key never crosses the wire, so the same value must exist in Fly — which Pulumi does not manage | Owner-set ESC `animichi-neon-secrets:INGEST_SIGNING_KEY` (`fn::secret`) → native `cloudflare.SecretsStoreSecret` → `workers/catalog/wrangler.toml` binding → `workers/catalog/src/ingest/anitabi-egress.ts` (`.get()`; absent or empty resolves to `undefined` and the fetchers refuse — nothing shape-checks the key) | Missing or blank blocks staging, production, and rollback at preflight, exactly like the vendor keys above — the same required, non-empty stack config. A value Fly does not hold is a 401 on every anitabi fetch — ingest reaches no points at all — so rotate Fly first (the service accepts a current and a previous key, then drops the old one), ESC and the apply after. One Fly app serves both environments, so both ESC values move with that pair |
| `CEILING_STORE_URL` | `fly secrets` on `animichi-anitabi-egress` only — owner-set, and outside the Pulumi/ESC plane entirely, which is the same asymmetry the row above records for this key's Fly copy (#1812) | **The address of the external window the egress rate ceiling spends from** (#1810, #1824): the **Private URL** of the Redis `fly redis create` provisions — a `redis` address with the store's own password inside it — holding the last hour's admissions, one per member of a sorted set. It is the ONE name for that window: #1824 retired the separate `CEILING_STORE_TOKEN` along with the HTTPS REST adapter that read it, because a Private URL is the only value the store hands out. No product data, no data-plane credential | Provisioned by the operator (`fly redis create`, primary region `nrt`), then `fly secrets set CEILING_STORE_URL="<the Private URL>" --app animichi-anitabi-egress`; read by `apps/anitabi-egress/src/egress-config.ts`, dialed by `start-egress-server.ts`, spoken to by `redis-tcp-ceiling-store.ts`. Never read by a Worker | **Missing, unreadable, or not a `redis` address → the service refuses every request with `configuration`**, because a ceiling it cannot count is not one: anitabi ingest stops entirely rather than running uncounted. Rotate it alone — nothing else holds the value, so no ordering applies, and a fresh store starts with an empty window. A password the store rejects (`NOAUTH`/`WRONGPASS`) is refused, which the service turns into a `ceiling` refusal rather than an upstream one |

## Referenced by nothing

Found by grepping every secret name across `.github/workflows/` and the edge Worker's declared
vars and bindings, against
every source tree in the repo, against a read-only `gh secret list` name snapshot taken 2026-08-01.
No GitHub copy of these names is left — the owner had the last ones deleted on 2026-11-23 — so the
action column is the record of *why* each deletion was safe rather than a backlog.
**They were never one kind of finding** — read it before treating them as one:

The **GitHub copies** column is the second, independent fact, and it is the one that dates.
`gone by 2026-09-23` means a read-only `gh secret list` against the repository and all four
environments that day found the name in no scope; the `copilot` and `release-build` environments
held no secrets at all, and the `dependabot` scope was empty. `deleted 2026-11-23` names the stores
that still held the name until the owner's deletion; the read-only `gh secret list` of 2026-11-23
found none of these names in the repository, `staging` or `production` store. Either way, only the
action's non-GitHub half (a provider-side revocation, a Worker still to retire) can remain.

| Secret | Finding | Owner action | GitHub copies |
|---|---|---|---|
| `STAGING_GATE_TOKEN` | **Dead.** D3 (#1369) deleted the staging WAF gate this credential opened, along with `scripts/setup-staging-gate.sh` and the `stagingGate*` stack config; Cloudflare Access replaced it, and nothing in the repository reads this name any more | `gh secret delete STAGING_GATE_TOKEN` on the `staging` environment — no dependency left to check | deleted 2026-11-23 (`staging`) |
| `AGENT_DATABASE_URL` | The production maintenance Worker may still read this DSN, but no current workflow forwards it | Confirm whether the maintenance Worker remains deployed; wire it into CD if retained, otherwise retire the Worker and then delete the secret | gone by 2026-09-23 |
| `GCP_SA_KEY` | A GCP service-account private key, added 2025-12, referenced nowhere in code or workflows — the only row here with a real blast radius if it leaked (a live cloud credential, not an inert config name) | Check GCP IAM for any usage of this SA outside this repo; if none, revoke it in GCP first, then `gh secret delete GCP_SA_KEY`. Open an issue to track — do not batch with the rows below | gone by 2026-09-23 |
| `GCP_PROJECT_ID` | Companion to `GCP_SA_KEY`, same 2025-12 origin, referenced nowhere | Delete once `GCP_SA_KEY` is confirmed dead and revoked | gone by 2026-09-23 |
| `CLAUDE_CODE_OAUTH_TOKEN` | Added 2026-05, referenced nowhere | `gh secret delete CLAUDE_CODE_OAUTH_TOKEN` — no dependency to check first | gone by 2026-09-23 |
| `ZETA_API_KEY` | Model-provider key for Z.AI — was listed in the edge Worker's container env-forwarding allowlist (deleted with the container in #1605) but **no workflow ever passed it** and no source reads it, a broken chain. Retired under the MiMo-only key convergence (#684): removed from the forwarding allowlist, with the policy decision (Zeta is not a wanted provider) recorded in the `workers/api/wrangler.toml` comment block | `gh secret delete ZETA_API_KEY` — no dependency to check first | gone by 2026-09-23 |
| `OPENAI_COMPAT_API_KEY` | Read only by the retired Python agent's settings (deleted in #1607) and listed in the edge Worker's container env-forwarding allowlist (deleted with the container in #1605); **no workflow ever passed it** | No code reads it any more: remove its `workers/api/wrangler.toml` declaration, then `gh secret delete OPENAI_COMPAT_API_KEY` | gone by 2026-09-23 |
| `ANTHROPIC_API_KEY` · `ANTHROPIC_BASE_URL` | Repository secrets present in the 2026-08-01 snapshot, but no workflow or source file references either name; the old Dependabot/Claude path was retired | Confirm no external automation still uses them, then delete both repository secrets | gone by 2026-09-23 (both names) |
| `NEXT_PUBLIC_MAPBOX_TOKEN` | Repository secret present in the 2026-08-01 name snapshot, but no workflow, `apps/web` source, or edge Worker var references it. The current map stack is MapLibre GL + Protomaps PMTiles and the Mapbox ADR is explicitly retired/banned. If a future Mapbox integration is approved, this `NEXT_PUBLIC_` token would be a **public browser client token**, not a server secret; it would need URL restrictions and a public build variable instead of secret forwarding. | Confirm no external deployment still consumes it, revoke the token in the Mapbox console, then `gh secret delete NEXT_PUBLIC_MAPBOX_TOKEN`. Do not move it to Live or add it to the Worker's declared vars | gone by 2026-09-23 |
| `GEMINI_API_KEY` | Was Live (this table, above) until #656 (2026-08-04): photo-search recognition moved to the main agent's multimodal input instead of the standalone `GeminiVisionProvider`, and #1604 (2026-09-16) deleted that surface with the `photo_vision` module — so nothing in the edge Worker's declared vars and bindings, `wrangler.toml`, or any workflow reads this name anymore | `gh secret delete GEMINI_API_KEY` — no dependency to check first, the code path it fed no longer exists | gone by 2026-09-23 |
| `CORS_ALLOWED_ORIGIN` | Was Live (this table, above) until #1047 (2026-08-15): demoted to a checked-in **wrangler var** — `[env.*.vars].CORS_ALLOWED_ORIGIN` in `workers/api/wrangler.toml` (asserted by `workers/api/test/auth-config.test.ts`); no workflow forwards `${{ secrets.CORS_ALLOWED_ORIGIN }}` anymore, so any residual GitHub secret (repo-level or `production` environment) is a dead binding | `gh secret delete CORS_ALLOWED_ORIGIN` (repo) and `--env production` if present — the value now lives in the checked-in wrangler vars | deleted 2026-11-23 (`production`); the repository copy was gone by 2026-09-23 |
| `NEON_AUTH_JWKS_URL` | Was Live (this table, above) until #1047: the edge's only identity source is now provisioned as a Cloudflare Secrets Store entry (name constant `NEON_AUTH_JWKS_VAR` in `infra/src/neon-auth.ts`, value written by the infra/database-access stack `index.ts`) with the checked-in wrangler var as the dev/placeholder path — no workflow references `${{ secrets.NEON_AUTH_JWKS_URL }}` anymore | `gh secret delete NEON_AUTH_JWKS_URL --env staging` and `--env production` if present — the value now lives in the Cloudflare Secrets Store / wrangler vars | deleted 2026-11-23 (`staging` · `production`) |
| `CLOUDFLARE_PULUMI_API_TOKEN` | Was Live (this table, above) until #1078: the Pulumi-plane Cloudflare token now reaches `pulumi up` from the `animichi/staging` / `animichi/prod` Pulumi ESC environments, injected by `pulumi/esc-action` under the ESC key `CLOUDFLARE_API_TOKEN` after the OIDC login. No workflow, action, or script reads `${{ secrets.CLOUDFLARE_PULUMI_API_TOKEN }}` any more | All three copies were deleted on 2026-11-23, after the condition this row used to name was met: #1078 (closed 2026-09-05) moved the Pulumi-plane token onto ESC and a CD run has proved that path | deleted 2026-11-23 (repository · `staging` · `production`) |
| `NEON_API_KEY` | Was Live (this table, above) until #1078: the Neon provisioning key for `animichi-neon-secrets` now comes from the same two ESC environments under the same-named ESC key. Its one workflow reference is the `stage` job's staging rebuild (`infra/database-access/reset-staging-baseline.sh`, #1625), where `neonctl` spends it; that step reads it from the ESC step's own output (`steps.esc.outputs.NEON_API_KEY`), not from the export list, and `promote-production` never reads it. A `pulumi up` never reads the name, because both programs construct the Neon provider from the `neonApiKey` stack config (`infra/database-access/index.ts`). `cd-credentials.test.rb` keeps every ESC export list inside the Pulumi plane plus staging's Access pair and pins that exactly that one step holds this name | Same as the row above: the repository copy was deleted on 2026-11-23, and the ESC path it waited on landed in #1078 | deleted 2026-11-23 (repository) |
| `PULUMI_BACKEND_URL` · `PULUMI_CONFIG_PASSPHRASE` · `R2_ACCESS_KEY_ID` · `R2_SECRET_ACCESS_KEY` | Were Live (this table, above) until #1077: Pulumi state and `secure:` encryption moved to Pulumi Cloud, CI logs in with `pulumi/auth-actions` (GitHub OIDC), and the pre-apply R2 state export retired with the backend. No workflow, action, or script reads any of the four | Deleted on 2026-11-23. They were the documented fallback of the one-time export/import in `docs/ops/deployment.md` ("One-time migration"), so deleting the old R2 state backend's credentials closed its fallback window for good; the owner accepted that | all four deleted 2026-11-23 (repository · `staging` · `production`) |
| `CATALOG_DATABASE_URL` | Migrated to the Cloudflare Secrets Store (#912 PR2): the catalog Worker's staging DSN now arrives via the `[[env.staging.secrets_store_secrets]]` binding in `workers/catalog/wrangler.toml`, so no workflow or GH secret reference remains. The staging GitHub copy has since been deleted | Nothing left on GitHub: the Secrets Store binding is the only home this DSN has | gone by 2026-09-23 |
| `USERS_DATABASE_URL` | Migrated to the Cloudflare Secrets Store (#912 PR2): the users Worker's staging DSN now arrives via the `[[env.staging.secrets_store_secrets]]` binding in `workers/users/wrangler.toml`, so no workflow or GH secret reference remains. The staging GitHub copy has since been deleted | Nothing left on GitHub: the Secrets Store binding is the only home this DSN has | gone by 2026-09-23 |
| `SUPABASE_DB_URL` | The Python runtime reads only `AGENT_SVC_DATABASE_URL`. #1370 removed this unused key from forwarding, required inputs and proposed Store resources/bindings. Existing online copies are outside this source change | The GitHub copies were deleted on 2026-11-23; retiring any other online copy still needs its own live-state review | deleted 2026-11-23 (repository · `staging`) |
| `TURNSTILE_SECRET` · `ANON_ID_SECRET` | CD no longer uploads runtime secrets, and since #1676 neither is ESC config either. Active anonymous access reads both; provisioning and bindings follow `anonymousAccessEnabled`. `TURNSTILE_SECRET` is the adopted widget's provider-read secret, `ANON_ID_SECRET` is generated (`random.RandomPassword`), the staging stack owns the account's one widget and any other stack reads it through the `getTurnstileWidget` data source. The owner authorized the first-apply rotation of the staging identity seed | Preserve legacy Worker copies until the applicable live cutover gates pass; later identity resets require their own authorization. A declaration removal leaves the live copy in place (`retainOnDelete`), and re-enabling access must import that retained secret by id or delete it — re-declaring the name fails | deleted 2026-11-23: `TURNSTILE_SECRET` (repository · `staging`), `ANON_ID_SECRET` (repository) |
| `NEON_DATABASE_URL` | Was Live (this table, above) until #1365 (C3): production migrations now go through the migrator Worker on GitHub OIDC exactly like staging, so the Atlas transitional step and its `${{ secrets.NEON_DATABASE_URL }}` are gone from `.github/workflows/cd.yml` — no workflow references the name any more (`.github/test/cd-credentials.test.rb` asserts zero database credential references). The catalog/users runtime DSNs already came from Cloudflare Secrets Store bindings, and the migrator reads its own `MIGRATOR_DATABASE_URL` store secret provisioned by `infra/database-access/index.ts` | Not deleted piecemeal: the repo, `staging` and `production` copies went with the other GitHub secrets on 2026-11-23, when nothing read them (#1057 closed not-planned) | deleted 2026-11-23 (repository · `staging` · `production`) |
| `SUPABASE_URL` · `SUPABASE_ANON_KEY` | Retired Supabase auth-plane credentials. No source, workflow, release manifest, or runtime reads either name after the Neon Auth hard cut | `gh secret delete SUPABASE_URL` then `gh secret delete SUPABASE_ANON_KEY`. (`SUPABASE_DB_URL` is a separate retired DSN input.) | both deleted 2026-11-23 (repository) |
| `SUPABASE_SERVICE_ROLE_KEY` | Retired Supabase service-role credential. No source, workflow, release manifest, or runtime reads it | `gh secret delete SUPABASE_SERVICE_ROLE_KEY` | deleted 2026-11-23 (repository) |

Every GitHub copy in this table is gone, so what can still be open is a row's non-GitHub half: the
external IAM check and GCP-side revocation for `GCP_SA_KEY`, the provider-side revocation of the
Mapbox token, and a keep-or-retire decision (not a delete) on the one remaining broken chain,
`OPENAI_COMPAT_API_KEY` — `ZETA_API_KEY`'s retirement was already decided in #684 (MiMo-only).

## Catalog launch recovery

1. Approve the catalog deployment that applies `lifeodyssey/animichi-neon-secrets/prod`.
   Verify that the stack publishes the secret output `catalogAdminToken`. This is the same
   generated value as `CATALOG_ADMIN_TOKEN_PROD` in Cloudflare Secrets Store. Keep the
   existing password resource and Store entry intact. Never print the output.
2. In `lifeodyssey/animichi/prod`, use `fn::open::pulumi-stacks` to import that stack and map
   its `catalogAdminToken` output to `environmentVariables.CATALOG_ADMIN_TOKEN`. Keep the
   secret marking. Do this only after the output exists so opening production ESC still
   works during the initial deployment. The rerun job exports only this variable.

Before dispatch, confirm proxied apex DNS and the exact route in
[manual launch recovery](deployment.md#manual-launch-recovery). Keep the token out of inputs,
URLs, logs and receipts.

## Staging Cloudflare Access service tokens (D3 #1369)

The staging stack exports a client ID and a client secret for each of two service tokens.
Only the secrets are sealed with `pulumi.secret`. Neither pair belongs in GitHub secrets or
Worker bindings. Staging ESC imports the following pair for `animichi-staging-ci`.

| ESC key | Scope | What it is | Source | Read by | Rotation |
|---|---|---|---|---|---|
| `CF_ACCESS_CLIENT_ID` | `environmentVariables` of `lifeodyssey/animichi/staging` only | The public half of the Cloudflare Access service token; Access matches it in the `CF-Access-Client-Id` header | Stack output `stagingAccessClientId` of `seichijunrei-infra`/`staging` (`infra/src/staging-access.ts`), imported by the environment's `pulumi-stacks` provider | CI: `pulumi/esc-action` in `cd.yml`'s `smoke` job, which exports these two names and nothing else. Local: `esc env open`. In code: `packages/contract/src/access-service-token.ts`, read by `.github/scripts/staging-smoke-check.sh`, `e2e/playwright.config.ts` and `workers/api/api-test/lane-origin.ts` | Bump `clientSecretVersion` on the Pulumi resource; ESC re-reads the output on the next open. **The token itself still expires — see the deadline below** |
| `CF_ACCESS_CLIENT_SECRET` | same | The secret half, matched in the `CF-Access-Client-Secret` header | Stack output `stagingAccessClientSecret`, sealed with `pulumi.secret` so it is ciphertext in Pulumi Cloud state | same | same |

The same staging Service Auth policy also accepts `animichi-staging-service-principal`.
After deployment the owner maps `stagingServicePrincipalClientId` and
`stagingServicePrincipalClientSecret` separately in staging ESC, leaving the CI imports above
unchanged. Rotate each token independently via its own `clientSecretVersion`.

Production has no Access application or service tokens. The two CI keys are useless apart — Access
answers a request carrying one of them exactly as it answers one carrying neither, so every
consumer refuses a half-declared pair by name rather than sending a request that comes back
looking like a broken deploy.

### It expires. Nothing tells you.

`infra/src/staging-access.ts` sets `duration: "8760h"`, which is **one year** — the provider's own
default, written out so the number is visible. An earlier revision of this table said the token is
"never rotated by time"; that was true of *rotation* and false about *expiry*, which is the
distinction that matters at 03:00 when CI cannot reach staging.

- **Check each expiry separately.** Each token expires one year after creation. The four Access
  stack outputs cover the two credential pairs. Neither token's `expiresAt` is exported. Read
  each date under Zero Trust → Access → Service Auth or through the service-tokens API.
- **CI token.** CD run 34189880991 created `animichi-staging-ci` on 2026-09-08 (PR #1498),
  so its original expiry is around 2027-09-08. Track the service principal's expiry separately
  from its first staging apply.
- **Extend it** (same client id and secret, one more year): the dashboard's **Refresh** button on
  the token, or `POST …/access/service_tokens/{id}/refresh`. Changing `duration` on the Pulumi
  resource sets a new lifetime too.
- **Replace the secret** (new value, same token): bump `clientSecretVersion` on the Pulumi
  resource, which is the rotate call underneath —
  `previousClientSecretExpiresAt` is the grace window during which the old secret still works, so
  set it far enough out to cover one CD run and let ESC re-read the output. Omitting the grace
  window revokes the old secret immediately.
- **Who gets warned: nobody, today.** Cloudflare can email an "Expiring Access Service Token"
  notification a week before expiry, but it is a Notifications rule an account admin has to create
  by hand; it is not on by default, and nothing in this repository creates or asserts it. Unless
  the owner has already added it out of band, expiry surfaces as
  callers using the expired token getting the Access login page — the same symptom as a wrong value.
  **It is declarable, and this PR deliberately did not declare it.**
  `@pulumi/cloudflare@6.19.0` does carry the alert: `NotificationPolicy` accepts
  `alertType: "expiring_service_token_alert"` (`notificationPolicy.d.ts`, in the `alertType`
  enum — the docstring prints underscores as `*`), alongside a required `accountId`, `name` and
  `mechanisms`. What stopped it is the `mechanisms.emails` destination: Cloudflare only dispatches
  to an address the account has verified, and an unverified one fails the apply — inside the
  `CD / staging` job's foundation unit, which would take the whole release cohort down for a
  reminder. Declaring it
  is a small, separate change once the owner has confirmed a verified destination.
- **Issue #1523 tracks only the CI token's deadline**, "ops(infra): renew the staging access
  service token before 2027-09-08" — the owner reminder this subsection previously left to a
  calendar nobody could see from the repository, which is the gap CodeRabbit flagged on PR #1520.
  It is the one place the date is actionable rather than merely written down. When the token is
  refreshed, or its secret rotated, move the date above and that issue together: two records that
  disagree about when CI stops being able to reach staging are worse than one.

**Failure modes.** A wrong or revoked value locks CI, the browser lane and every local staging
lane out of staging at once (they answer with the Access login page, not a 4xx from the app);
production is unaffected. Renaming either stack output silently empties the ESC key — ESC
imports an unresolvable output as nothing — which is why `infra/topology-staging-access.test.ts`
pins both names.

## Cloudflare Secrets Store (not GitHub secrets)

#912 PR2 moved the per-component Neon DSNs out of GitHub secrets and into the **Cloudflare
Secrets Store** (the account's default store, id `66c9bb0faef644b4a0671bb7d90d98bd`; a second
store is refused by the account plan, `maximum_stores_exceeded`). Values are managed by the
`infra/database-access` Pulumi stack (per-component DSNs and, since #1915, one password secret per
runtime role; see its `index.ts` for the role→secret mapping). The second #1915 commit moves role
creation itself to the migrator Worker's `/migrate` SQL step. Runtime credentials are additionally
declared in `runtime-secrets.ts`; the active base names and their `_PROD` counterparts follow the
cutover gates above. The established database bindings are:

| Store secret | Worker binding | Consumed by |
|---|---|---|
| `CATALOG_DATABASE_URL` | `DATABASE_URL` | `workers/catalog/wrangler.toml` `[[env.staging.secrets_store_secrets]]` → `workers/catalog/src/index.ts` (`await env.DATABASE_URL.get()`) |
| `CATALOG_DATABASE_URL_PROD` | `DATABASE_URL` | `workers/catalog/wrangler.toml` `[[env.production.secrets_store_secrets]]` → `workers/catalog/src/index.ts` |
| `USERS_DATABASE_URL` | `DATABASE_URL` | `workers/users/wrangler.toml` `[[env.staging.secrets_store_secrets]]` → `workers/users/src/index.ts` |
| `USERS_DATABASE_URL_PROD` | `DATABASE_URL` | `workers/users/wrangler.toml` `[[env.production.secrets_store_secrets]]` → `workers/users/src/index.ts` |
| `AGENT_SVC_DATABASE_URL` | `AGENT_SVC_DATABASE_URL` | `workers/api/wrangler.toml` `[[env.staging.secrets_store_secrets]]` → the native host/gateway (`workers/api/src/agent/host/native-bootstrap.ts`, `workers/api/src/gateway/native-history.ts`, `workers/api/src/gateway/native-stream.ts`) reads Neon directly |
| `AGENT_SVC_DATABASE_URL_PROD` | `AGENT_SVC_DATABASE_URL` | `workers/api/wrangler.toml` `[[env.production.secrets_store_secrets]]` → the same native host/gateway consumers (W4-1, #1314) |
| `CATALOG_SVC_PASSWORD` / `CATALOG_SVC_PASSWORD_PROD` | `CATALOG_SVC_PASSWORD` | `workers/migrator/wrangler.toml` `[[env.*.secrets_store_secrets]]` → `workers/migrator/src/service-roles.ts` (#1915) |
| `USERS_SVC_PASSWORD` / `USERS_SVC_PASSWORD_PROD` | `USERS_SVC_PASSWORD` | `workers/migrator/wrangler.toml` `[[env.*.secrets_store_secrets]]` → `workers/migrator/src/service-roles.ts` (#1915) |
| `AGENT_SVC_PASSWORD` / `AGENT_SVC_PASSWORD_PROD` | `AGENT_SVC_PASSWORD` | `workers/migrator/wrangler.toml` `[[env.*.secrets_store_secrets]]` → `workers/migrator/src/service-roles.ts` (#1915) |

The three #1915 runtime-role password secrets follow the same staging/`_PROD` split and bind to
the migrator Worker alone — never a runtime Worker; those bindings land with the card's second
commit, and `workers/migrator/src/service-roles.ts` applies each password to its role on
`/migrate`.

Bindings are declared per environment in `wrangler.toml` (`secrets_store_secrets` is
non-inheritable) and are applied automatically by `wrangler deploy` — no CI secret upload step
exists for them. The fail-closed guard is the binding itself: a missing store id/secret fails
the deploy API call, and `env.<binding>.get()` throws at runtime if the secret is ever deleted.
Note that `secrets.required` must NOT list a name that is also a Secrets Store binding —
wrangler rejects a name assigned to both binding types.

Catalog, users and the agent service all have distinct staging and `_PROD` store secrets because
both environments share one Cloudflare store — the account plan refuses a second, so the secret
name is the only thing separating the two environments' credentials. Their runtime DSNs are
bindings in both environments; CI does not upload them.

The agent-service binding was staging-only until W4-1 (#1314), which provisioned the production
`agent_svc` DSN through the `infra/database-access` prod stack and bound it on the production edge
Worker. The binding supplies the native host's Neon DSN; the native route policy has no runtime
switch. `SUPABASE_DB_URL` has no consumer (#1370 removed its unused forwarding requirement without
deleting any online copy). Local dev uses `.dev.vars` strings; Python settings enforce
`AGENT_SVC_DATABASE_URL`.

## Adding a new secret

Pick the matching chain above. A new **runtime** secret does not go through CI at all: declare it
in `infra/database-access` as a `cloudflare.SecretsStoreSecret`, bind it in the consuming Worker's
`wrangler.toml`, declare it on the Worker's `Env` type when the Worker reads it, and record
it in this inventory. Do not add it to a workflow, and do not use `cloudflare/wrangler-action`'s
`secrets:` input — `cd-credentials.test.rb` fails the build if either appears. A **CI-plane**
credential (something a job itself must present, like the Cloudflare deploy token) belongs in the
matching Pulumi ESC environment. For a non-secret Wrangler var, use `ANON_DAILY_COST_BUDGET_USD`
as the reference.

## Handling

- Never paste a value into chat, a PR body, an issue, or a commit message. This repository
  has burned two secrets that way (a Turnstile secret on 2026-07-26, a Logfire read token
  on 2026-07-29) — in both cases the leak happened while *reporting* a rotation.
- Shared-environment deploys are **CD-only**. Developers must not run deployment commands from a
  workstation; the reviewed main-only `cd.yml` promotion is the supported write path. Secret
  *writes* are no longer a CD action at all: CI uploads no runtime secret (#1364), and Pulumi
  provisions the Secrets Store entries from Pulumi ESC. Until #1370 lands, rotating one of the
  active edge runtime secrets is an owner-run `wrangler secret put` against the target Worker.
- Keep values out of process arguments in every approved provisioning path. A GitHub secret
  body-file/stdin interface (for example, `openssl rand -hex 32 | gh secret set <NAME>
  --body-file -`) avoids placing the value in argv; this is CI/admin automation guidance, not a
  command for developer workstations. A `--body "..."` value can be exposed through process
  listings, `/proc`, shell tracing, or persisted command history. Stdin avoids argv exposure but
  does not make the value public-proof, so never echo it or write it to a shared file.
- When a value must be identified, quote a prefix and a length (`pylf_v…[55 chars]`), never
  the whole thing.
- Non-TTY Wrangler secret writes can create a missing Worker — a `wrangler secret put` against a
  mistyped name silently provisions an empty Worker under it. That is one of the reasons CI no
  longer writes secrets at all; when the owner rotates one by hand, check the Worker name first.
