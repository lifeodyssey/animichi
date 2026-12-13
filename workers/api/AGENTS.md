# workers/api — AGENTS.md

TypeScript Cloudflare Worker (Hono): the **request gateway**. Owns
identity/rate-limit/turnstile enforcement, routing + forwarding to Catalog / Users, the native
agent tier, and the image/tile proxies — the `map-tiles` and `docs-assets` arms read private R2
objects through `/tiles/*` and `/img/docs/*` (the docs key form is `docs/DOCS_POLICY.md` rule 7).
**No pilgrimage domain model** — it is Gateway tier, never a `domain` layer under `src/`. The HTML surface lives in
`apps/web`.
Root guide: `../../AGENTS.md`. Sibling worker guides: `../catalog/AGENTS.md`, `../users/AGENTS.md`.

Native tools, facts and deterministic selection rules are consumed through `@animichi/agent`
(`../../packages/agent/README.md`). Native SDK objects remain the execution authority; the
retired run engine and envelope paths have no forwarding modules.

## Commands (from `workers/api/`)

- pnpm. `pnpm test` — the Worker's whole deterministic gate set, in one command (#1358): the
  node:test suite under `test/*.test.ts` (doubles in `test/doubles/`), then `test:chat-answer-part`
  (`packages/contract/test/chat-answer-part.test.ts` — it guards THIS package's `data-response`
  projection, so it runs in this lane and not only when the contract changes), then
  `test:bundle-smoke`, then `test:ratelimit-namespace`
  (`scripts/check-edge-ratelimit-namespace.sh` and its behavioral test, which moved here from
  `.github/scripts/`). From the repo root the same command is `pnpm run test:worker` (forwards to
  `pnpm --filter api test`; `make test-worker` likewise).
- `pnpm run test:bundle-smoke` builds artifacts through the official Wrangler dry-run CLI and
  executes them in workerd. Entry tests reject esbuild, Node-only eval/conformance leakage,
  and exercise the native tools' request and response validation. `sealed-bundle.test.ts` starts
  the release build of the whole Worker (`.github/scripts/release/build-worker.mjs api`), the
  bytes CD uploads, and asserts an unknown path answers its 404. `sealed-prisma-load.test.ts`
  builds that release once and observes it twice: booted, its anonymous transcript reads drive
  the first database use until the client tries a loopback listener the test owns (CD's staging
  smoke requests only `/healthz`, which builds no client), and `wrangler check startup` profiles
  its startup for ArkType or geography-pack samples, the work Prisma's first load does. The old
  zero-Zod rule was replaced under the user's explicit 2026-09-10 native hard-cut authorization:
  validators used by the production SDK/oRPC contract are part of the runtime, not a forbidden
  library brand.
- `pnpm run test:native-host` runs actual default/resource-fault SessionAgent calls with local
  workerd, native Pi, the production tools and disposable PostgreSQL. It includes automatic
  scheduling, cold reattachment, lost replies, authority and settlement. Coordinate the local
  database slot before this lane; no paid models or hosted database are used.
- `pnpm run test:catalog-api` — opt-in staging lane (`api-test/*.test.ts`, W1-4 #1253) for the
  catalog tools, against a deploy carrying the native agent candidate, plus the BYOK probe's
  invalid-key evidence (W2-3 #1289; the valid-key case is the owner's manual step, because it
  needs a key that must not be written down). Two halves: the five
  catalog procedures still have no public door (spec Appendix D), and one real `POST /v1/chat`
  through the deployed edge calls `resolve_anime` and is readable back by conversation id — the
  (api) evidence #1253 had to defer until the route switch. Fails closed without
  `CATALOG_API_ORIGIN` + `AGENT_TURN_BEARER`; never in CI. Why the turn is signed in and the
  anonymous journey is manual: `api-test/README.md` and `docs/ops/w1-staging-journey.md`.
- `pnpm run test:agent-db` runs the bounded native recovery scanners against disposable
  PostgreSQL (`agent-db-test/README.md`). Admission and host integration have their own
  native lanes. Coordinate Docker use; never substitute a live database implicitly.
- `pnpm run typecheck` — `tsc --noEmit` (TypeScript 7.0.2 from the workspace catalog; the isolated
  linker means the package declares it itself).
- `pnpm run lint:oxlint` — type-aware oxlint, warnings denied.
- Deploy is CI-only: `wrangler deploy -c workers/api/wrangler.toml` from the repo root
  (hook `block-local-deploy`). Never deploy locally.

## Native agent layout (2026-09-10 hard cut)

- `src/entry.ts` exports `SessionAgent` as the deployed `AgentSession`; `src/app.ts` composes
  the existing authenticated gateway. `/v1/chat` always selects the native tier.
- `src/agent/host/` initializes direct Prisma/Neon SessionRepo and Models from Env, owns
  explicit exclusion, ephemeral operation credentials, native schedule/keepalive and recovery.
- `src/agent/admission/` persists request keys and quota coordinates before actual native
  accept. `src/agent/recovery/` discovers admissions, selection intents and independent
  unsettled obligations. Native inspectExecution/getResult are the execution witnesses.
- `src/agent/settlement/native-settlement.ts` reads immutable native results/usage and writes
  the existing billing aggregates plus settlement marker in one business transaction.
- `@animichi/agent/harness` composes the seven native tools. Catalog uses the original oRPC
  contract validators; model/web/catalog transport uses Workers-supported manual redirects
  and refuses redirects before any credential can leave the permitted origin.
- Native business tables and runtime storage are in `packages/pi-session-neon`. The conversation
  ledger (`sessions`, `turn_reservations`) and the three usage meters (`daily_usage`,
  `anon_daily_message_count`, `user_daily_message_count`) are built by that same chain as raw-SQL
  objects the data-plane contract does not declare (spec §4.12), and are queried directly through
  bounded native SQL; do not copy them or revive old run state.
- Selection and facts use shared native tools/hooks and typed custom entries. Live chat uses
  native watch with AI SDK framing; transcript GET reads native storage directly. The request
  digest and current owner authorize read-only reconnection while the driver remains exclusive.
  No old engine, dual-write, TurnModel or executor facade is an acceptable fallback.
- Local artifact tests live in `bundle-smoke/`; full native business integration tests live in
  `host-integration-test/` and `admission-test/`. Production code never imports test fixtures.

## Runtime rules

- Edge verifies identity but does **not** re-authenticate Users: `/v1/users/*` gets
  `Authorization` stripped and verified identity forwarded as `X-User-Id`/`X-User-Type` (AUTH-2
  #950); `src/identity/auth.ts` resolves anonymous vs Neon-Auth JWT (the
  `sk_*` API-key path and the `agent` identity class are deleted, AUTH-1 #945), and
  `src/gateway/forward.ts` injects the identity headers.
- Every request gets one ID at entry (`src/gateway/request-id.ts`): a minted UUID, never the
  caller's `X-Request-Id` or `cf-ray`, held in the request's `AsyncLocalStorage` scope. The Users
  and public catalog forwards send it on `X-Request-Id` (`@animichi/contract/internal-binding`) and
  the response returns it under that name. A structured record wraps its fields in
  `withRequestId(...)`, which adds `request_id` inside a request and nothing outside one.
- **`Server-Timing` on staging's popular read** (`src/gateway/server-timing.ts`). On staging alone
  (`APP_ENV === "staging"`, fail-closed), `GET`/`HEAD /catalog/public/popular` appends the gateway's
  segments (`edge-rate-limit`, `edge-catalog`, `edge-total`) beside catalog's `db-connect`,
  `db-query` and `total`, as metric names and milliseconds only. Production, development and an
  unset `APP_ENV` write no edge `Server-Timing`.
- Routing is Hono's: each route is one entry of `src/gateway/route-table.ts` (method, path
  template, record class, rate cell, service), mounted by `src/gateway/router.ts`; `app.ts` only
  wires it up. A route's rate cell (`src/gateway/rate-policy.ts`) is part of its entry, so routing
  and rate classification read one table. The table and the cells are pure, so they run under
  node:test with no Cloudflare bindings. New public paths go in the route table, not in a
  forwarding module. The public catalog surface — its path matcher and the
  query parameters each route accepts — is declared ONCE in `@animichi/contract/public-catalog`
  and read by this Worker's gateway and the catalog Worker's public middleware alike (#1691); an
  undeclared parameter is rejected before anything is forwarded.
- The catalog's `planItinerary` has exactly one door, `POST /v1/itinerary`
  (`src/gateway/itinerary-route.ts`): a verified account, the `DURABLE_PLANNING` cell, then a body
  read under `ROUTE_PLANNING_MAX_BODY_BYTES` and parsed by the contract's bounded
  `RoutePlanningInput` (`@animichi/contract/route-planning`: at most 500 point ids of 128
  characters, the saved-route caps). The forward carries the parsed plan and the request ID, never
  the caller's bytes, credential or headers. `/catalog/itinerary` itself stays unrouted.
- No container (deleted in #1605): `entry.ts` is a composition root exporting only `EdgeGuard` and
  `SessionAgent`, and `wrangler.toml` retires the class with a `deleted_classes` migration tag in
  every ring. That tag ships with the CD step that deletes the old container application first
  (`scripts/delivery/retire-edge-container.sh`, the #1589 migrator shape): dropping the class alone
  strands an application nothing can address. Do not reintroduce `@cloudflare/containers`, a
  `CONTAINER` binding or a
  `RuntimeContainer` class — `test/deployment-contract.test.ts` reads all three rings through the
  real wrangler parser, and `bundle-smoke/entry-bundle.test.ts` asserts the built entry's module
  graph and exports.
- `src/env.ts` owns both the binding types and `readStoreOrString`, which resolves native
  `SecretsStoreSecret.get()` bindings or plain local strings for the identity and Turnstile gates.
  Resolve before use; do not cache values across TS turns. Store rotation is visible on the next
  read, not the next process start.
- The native BYOK egress guard (`src/agent/egress/`) is the Worker-side egress policy, and it is a
  separate mechanism from the retired container `DENIED_EGRESS_HOSTS` glob list: it guards what
  this Worker's own agent tools may call, not an external process's network namespace.
- The agent tier reads `AGENT_SVC_DATABASE_URL` through the one client construction site,
  `src/native-client.ts` (contract JSON plus the geography runtime descriptor), and native
  `NeonSessionRepo`, with the database lifetime owned by the DO incarnation.
  `nativeClient()` is async: Prisma's runtime and the contract's validation load on its first
  call, through the slice `src/prisma-runtime-surface.ts`, not at startup, because Cloudflare
  refuses a Worker whose global scope takes longer than a second to evaluate, and building
  Prisma's and ArkType's schemas was 43% of this Worker's startup, measured locally. A static
  import of the slice brings that work back. One load serves an isolate, and a load that fails
  stays failed (`test/native-client-first-load.test.ts`); each caller answers it as it answers an
  unconfigured database (`test/native-client-load-failure.test.ts`). The slice also re-exports
  `zod/v4`, a bundler workaround: without it, esbuild drops zod's initializer call from bundles
  that load the MCP schemas eagerly, and those bundles fail to start with `ZodLazy is not a
  constructor`. When to delete it is written beside it.
  Secret Store/string bindings are resolved in default startup, never from `process.env`.
- New Agent execution uses the published Cloudflare `Agent` class and its own schedules.
  Do not add custom alarm state machines or a replacement Session implementation.
- `wrangler.toml` is the single config surface (`main = "src/entry.ts"`, resolved config-relative);
  routes are declared in Pulumi, never here (#541).

## Tests

node:test (no vitest, no workers pool). Two files in the suite still read a workflow verbatim,
and they are the whole list: `auth-config.test.ts` (#1047 — no deploy surface may carry
`secrets.NEON_AUTH_JWKS_URL` / `secrets.CORS_ALLOWED_ORIGIN`) and `migration-boundary.test.ts`
(every environment reaches the database only through the migrator Worker). A change under
`.github/workflows/` must keep `pnpm run test:worker` green for those two. Everything else that
used to pin pipeline text was deleted or repointed at the file owning the contract (#1373) —
`release-toolchain.test.ts` reads `package.json` manifests, not workflows, and
`staging-baseline-reset.test.ts` reads the reset SQL and the committed chain rather than
extracting shell out of `cd.yml`.
Do not add a new assertion about a job name, a step name, or an `if:` condition: pipeline shape
belongs to the contract tests in `.github/test`.
