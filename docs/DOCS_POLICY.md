# Documentation Policy

## Principle

Keep one architecture story and one task board.

Code and tests are the primary source of truth. Documentation should describe
stable boundaries, current entry points, and active plans only.

## Canonical Docs

| Document | Purpose |
|----------|---------|
| `README.md` | Repo entry point and current usage |
| `AGENTS.md` | Canonical root guide and index — identity, monorepo layout, core commands, cross-stack guardrails, the owner's testing rules, the rule for recording new knowledge, and one line per `docs/agents/*.md` and `.claude/rules/*.md` |
| `CLAUDE.md` | Claude Code pointer (`@AGENTS.md`) — same content as `AGENTS.md` |
| `docs/agents/*.md` | Shared agent knowledge every tool reads: package managers, commit and PR hygiene, tool routing, the harness and escalation path, delivery flow with the merge checks, review and verification, worktrees and local gates, CI and GitHub mechanics, code standards, database, infra and secrets, agent and eval, frontend, owner decisions, and the issue-tracker, triage-label, domain and Orca guides |
| `workers/catalog/AGENTS.md` | Catalog Worker (Hono / oRPC / Prisma 8) + data-platform conventions |
| `workers/users/AGENTS.md` | Live user-domain Worker (Hono / oRPC / Prisma 8) conventions |
| `packages/agent/AGENTS.md` | Platform-independent TypeScript agent domain library conventions |
| `packages/contract/AGENTS.md` | Cross-service oRPC/Zod contract conventions |
| `packages/prisma-geography/AGENTS.md` | Private Prisma geography extension pack conventions and test-only SQL boundary |
| `apps/web/AGENTS.md` | TanStack Start rebuild conventions |
| `e2e/AGENTS.md` · `infra/AGENTS.md` | Browser tests and IaC conventions |
| `.claude/rules/*.md` | Path-scoped rules loaded only for matching files |
| `docs/ARCHITECTURE.md` | Current runtime source reference and deployment evidence boundary |
| `docs/ops/deployment.md` | Deployment runbook |
| `docs/ops/secrets.md` | What each repository secret is for, who consumes it, and rotation impact |
| `docs/ops/anitabi-egress.md` | The fixed-address egress service the catalog fetches anitabi through, and how to operate it |
| `docs/iterations/README.md` | Main task tracker / session log / findings — pointer into the live iteration (no hardcoded `iterN`) |

## Docs Tree Map (W1)

Sole navigation for `docs/` — no docs-level README. Paths on the post-reorg layout (#908 W1).

| Path | Holds | Write policy |
|---|---|---|
| `docs/specs/` | Active, non-superseded design specs (ADRs live flat) | Superseded → `docs/archive/specs/` (one-way) |
| `docs/adr/` | Registered ADRs 0001–0015 (canonical; 0012–0014 are the V4 frontend set: washi design system & UI foundation, hybrid generative UI & Agent Bridge, clean-slate cutover with contract v2 & 4-Gate pipeline) | Amend via a new ADR |
| `docs/ops/` | Live runbooks (deployment, hardening, maintenance, …) | Update in place |
| `docs/iterations/` | Active iteration artifacts + `README.md` pointer | Per-iteration dirs |
| `docs/archive/` | `specs/` · `plans/` · `ops/` · `reviews/` · `design-sync/` · `mockups-demo/` · `landing-hero/` · `review-boards/` | Read-only history |
| `docs/design/` | Live design guidance (tokens, mascot, prompts) | Update in place |
| `docs/api-reference/` · `docs/agents/` | External API refs · agent guides | Update in place |

## Rules

1. Do not keep legacy and current architecture docs side by side.
2. Do not add separate roadmap files when the live iteration (see `docs/iterations/README.md`) already tracks the work.
3. If a subsystem is removed from the codebase, remove its docs in the same change.
4. Prefer linking to code paths over hardcoding volatile counts.
5. Planning docs may contain process detail; README and architecture docs should not.
6. Put operational docs under `docs/ops/` and iteration artifacts under `docs/iterations/`.
7. Docs images >1MB: never commit. They live in the private `docs-assets` R2 bucket (binding
   `DOCS_ASSETS`; staging uses `docs-assets-staging`) and are served only through the edge `/img`
   proxy (`workers/api/src/proxy/image-proxy.ts` → `docs-assets.ts`), which is also the gate:
   only `archive/**` keys with a raster-image extension (`png`, `jpg`, `jpeg`, `webp`, `gif`) reach
   the bucket, every path segment matches `^[A-Za-z0-9_][A-Za-z0-9._-]*$`, and a key is at most 256
   characters. **Canonical URL `https://animichi.com/img/docs/<key>`; the object key is the asset's
   repository path with its leading `docs/` segment dropped** — a repository path
   `docs/archive/<directory>/<asset>.<ext>` is stored as `archive/<directory>/<asset>.<ext>` and
   linked as `https://animichi.com/img/docs/archive/<directory>/<asset>.<ext>`. Anything else
   inside that namespace — the bare `/img/docs` prefix, another prefix, traversal, a non-image
   extension, an encoded separator or a second encoding level — answers the image proxy's existing
   400 rather than falling through to `image.anitabi.cn`. Legacy >1MB assets under
   `docs/archive/` are the strip candidates this bucket exists for (#915 P7).

## Agent-docs Network

- `AGENTS.md` is canonical in each documented directory; root routes to the deeper package guide.
- Every package `AGENTS.md` has a sibling `CLAUDE.md` containing exactly `@AGENTS.md` plus newline
  (11 bytes). Never duplicate the guide into the pointer file.
- Package guides cover: identity/ownership, grounded commands, conventions, key entrypoints, and
  real pitfalls. Keep root near 200 lines and package files near 120.
- `.claude/rules/*.md` are path-scoped policy overlays, not substitutes for package guides. Their
  YAML `paths` frontmatter must match the files whose behavior they govern.

## Single Sources Of Truth

The one canonical topic→source map for this repo. Root `AGENTS.md` links here instead of keeping a
second copy — two tables drift (the exact failure the Review Check below warns against). Paths are on
the current monorepo layout; `backend/…` and `worker/worker.js` are pre-monorepo/pre-rename and gone.

| Topic | Current source of truth | Notes / was |
|---|---|---|
| **Why** the architecture is shaped this way | `docs/specs/2026-06-13-architecture-adr.md` | Foundational ADR; its "全 TS on Workers" decision was later refined by the rebuild spec below |
| Database layer: ORM, migrations, spatial | `docs/specs/2026-09-12-prisma8-database-layer-spec.md` | Owner-signed 2026-09-13: Prisma 8 owns schema **and** query layer; Atlas and Drizzle retire; PostGIS stays. Spatial predicates via a private geography extension pack (debt: #1620). Supersedes the Atlas half of `docs/specs/2026-08-16-migrator-neon-connectivity-spec.md`. The Atlas chain and its gates were deleted in #1636 |
| **Current target** architecture (agent runtime and eval) | `docs/specs/2026-09-09-agent-on-pi-harness-spec.md` | Native Pi harness and Cloudflare Agents inside `workers/api`, Neon business authority and native Logfire evals. The 2026-09-01 spec retains its unmodified functional-parity criteria only where not superseded. **Supersedes SD-4 of `docs/specs/2026-07-06-frontend-rebuild-spec.md`**; that spec remains canonical for the web rebuild |
| Current runtime reference | `docs/ARCHITECTURE.md` | Native chat source, remaining services and deployment evidence boundary |
| Agent entry | `workers/api/src/gateway/agent-turn.ts` → `workers/api/src/agent/host/session-agent.ts` | Authenticated native Pi host |
| Agent shared types | Public Pi Session/AgentLane/results and `packages/agent/src/` domain schemas | No custom execution envelope |
| Agent tools | `packages/agent/src/harness.ts` + `tools.ts` | Seven native tools shared by serving and Eval |
| Catalog service (TS) + data platform | `workers/catalog/src/` — `ingest/` · `enrich/` · `publish/` · `adapters/inbound/` · `router.ts` | realizes the ADR's ingest→enrich→publish |
| Cross-service contract (zod = SoT) | `packages/contract/src/` (`models.ts`, `contract.ts`, `errors.ts`) + `packages/contract/README.md` | error registry + parity guard live here |
| User-domain service | `workers/users/` + `workers/users/AGENTS.md` | Live Hono/oRPC service over Neon, `/v1/users/*`; no token verification of its own — it trusts the edge-forwarded identity (AUTH-2 #950) |
| API Worker / auth / routing | `workers/api/src/entry.ts` (+ `src/app.ts`, `src/identity/auth.ts`) | was `worker/worker.js`, then `worker/` (iter6 C2) |
| Deploy wiring | `workers/api/wrangler.toml` + `workers/api/src/entry.ts` + `docs/ops/deployment.md` | deployment.md = canonical runbook |
| DB — catalog/user data (data plane) | **Neon Postgres**; one Prisma 8 chain in `packages/db-schema/migrations/` is the whole migration authority (#1626, #1636). Since #1633 every catalog/users query is a builder plan over the contract that chain generates, run on a per-request runtime | data plane; no Hyperdrive; the legacy `supabase/migrations/` tree is archived/historical (issue #1000) |
| DB — private geography extension | `packages/prisma-geography/` + `packages/prisma-geography/AGENTS.md` | Prisma 8 control/runtime extension for `geography(Point,4326)` and metre/KNN operations; the chain's Prisma config and the migrator load its control descriptor, and the catalog, users and api Workers its runtime descriptor (#1623 shipped the pack without moving them) |
| DB — auth | **Neon Auth (Better Auth)** integrated in `apps/web`; the edge verifies Neon JWKS only (AUTH-2 #950) | `docs/ops/auth-migration-neon.md` runbook |
| Web app (the only browser surface) | `apps/web/` + `apps/web/AGENTS.md` (TanStack Start) | Legacy `frontend/` retired in #537; spec `2026-07-06-frontend-rebuild-spec.md` |
| Design tokens / system | `apps/web/` (animal-island-ui-tailwind); ref `docs/design/animal-island-ref/` | |
| Full product user journey | [User journey](design/user-journey.md) | Discovery, planning, walking and sharing; original implementation-status notes are historical |
| Chat journey and interaction decisions | [Chat journey component map](design/chat-journey-component-map.md) | Current Chat decisions, user-task/component mapping and handoff gaps; distinguish confirmed decisions, drafts and observed implementation |
| Eval | `packages/eval/src/native/` + `packages/eval/AGENTS.md` + `packages/eval/NATIVE.md` | Native task/observations and the documented in-process CLI; statistical oracles and exported source fixtures remain preserved; native assertions and suite migration are separate work |
| Testing strategy | `docs/testing-strategy.md` | |
| Deployment ops | `docs/ops/deployment.md`, `docs/ops/cloudflare-hardening.md`, `docs/ops/post-deploy-evidence.md`, `docs/ops/observability-export.md` | deployment.md = CD runbook; post-deploy-evidence.md = how a criterion whose evidence is a deployed observation is recorded and judged (#1695); observability-export.md = the Workers Observability → Logfire export runbook (destinations, shutdown, rotation, the staging leak canary) |
| Secrets architecture / worker secrets | `docs/adr/0003-secrets-architecture.md` | CF Secrets Store + Neon-hosted role passwords (`migrator` via Pulumi `neon.Role`; the three runtime roles by the migrator's SQL step since #1915); supersedes the ESC-first plan of #674 |
| CI/CD principle + identity boundary | `docs/adr/0006-platform-over-handwritten-ci.md`, amended by `docs/adr/0007-selected-release-artifacts.md`, `docs/adr/0010-production-topology-without-promotion.md`, `docs/adr/0011-egress-deployment.md` and `docs/adr/0015-catalog-only-production-deploy.md` | Native platform capabilities and OIDC audiences; explicit immutable artifact selection and whole-environment locks; the owner-dispatched topology-only production run; the egress service's own deployment and the private catalog first fill |
| Platform-over-hand-written, repo-wide | `docs/adr/0008-platform-over-handwritten.md` | Extends ADR 0006 decision 1 past the delivery lane; A/B/C buckets, the B adjudication log is #1593, evidence in `docs/iterations/production-readiness-2026-08/PLATFORM-OVER-HANDWRITTEN-INVENTORY.md` |
| Local development gates | `docs/ops/local-gates.md` + `.pre-commit-config.yaml` | changed-file routing (`--staged` pre-commit / merge-base pre-push); `commitlint.config.js` as the one commit-msg/PR-title validator; the pre-push gate `scripts/local-gates/pre-push-affected.sh` (a routing table per workspace package + the path buckets + a fail-closed whitelist); PR CI routes by pnpm's `--filter "...[<ref>]"`, which pre-push cannot use (pnpm/pnpm#12626); `make check-full` is the manual everything-run; browser e2e/live-Neon/evals/deploys stay in CI |
| Review gate (merge quality enforcement) | `docs/ops/review-gate.md` | native thread resolution + required checks + the two-way comment hook; the LLM status machinery retired 2026-08-31 |
| Orca card delivery (backend, Infra, CI/CD) | `docs/ops/orca-card-delivery.md` | Ready for Dev through squash merge; GLM/DeepSeek writers with /implement (2026-09-24 roster), different-model Matt review, eight-round limit (owner, 2026-12-05), PR feedback resolution; future worker-pool requirement |
| Orchestration mechanism (coordinator skill, launcher, reconciler, prompts, setup) | `docs/agents/orchestration.md` → private `lifeodyssey/zdev` | Moved out 2026-09-29; this repository keeps the rules a card must satisfy |
| Close-out campaign (2026-08) | `docs/specs/2026-08-08-repo-closeout-spec.md` | ADRs 0004/0005; merges restructure-spec × GOAL; waves P0–P8 |
| Repo-wide audit findings (latest) | `docs/specs/2026-09-05-repo-smell-audit.md` | Seven-report smell audit; §4 is the still-open ledger of its predecessor `docs/specs/2026-08-26-system-health-audit.md`, §7 the campaign split |
| Neon backup / RPO / bad-migration recovery | `docs/ops/neon-backup-rpo.md` | N5 (#860); PITR + HITL checklist; pairs with `migrations.md` |
| Iteration specs (live) | `docs/specs/` — 平层只放非 superseded spec(不维护名单;以 superseded 标注与 archive 位为准) | superseded spec 一律入 `docs/archive/specs/`(只进不出,iter6 A6/#640) |
| Iteration plans | 当前 iteration 的计划在 `docs/iterations/<iterN>/`;历史执行 plan 全部在 `docs/archive/plans/` | 平层不再新增 plan(iter6 A6/#640) |
| Iteration progress/handoff | `docs/iterations/<iterN>/`(progress、task_plan、handoff、status) | 根目录禁放(File Placement 规则) |

## Review Check

Before merging documentation changes:

- Is the doc still true after this patch?
- Does it duplicate another file?
- Does it describe code that no longer exists?
- Does it introduce a second architecture narrative?
