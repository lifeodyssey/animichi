# ADR-0014 · Clean-slate cutover, v2 contracts, and the 4-Gate frontend pipeline

**Status**: ACCEPTED (owner 2026-12-20)
**Scope**: how v4 lands — repository cutover strategy, the `@animichi/contract` major version, the frontend verification pipeline, engineering discipline, and which models build what.
**Parents**: [ADR-0012](0012-v4-washi-design-system-and-ui-foundation.md), [ADR-0013](0013-hybrid-generative-ui-and-agent-bridge.md). Execution plan: `docs/specs/2026-12-20-v4-codebase-design-and-tickets.md`.

## Context

The v4 rebuild rewrites the browser surface and the guest itinerary backend in one campaign. The greenfield posture of `docs/specs/2026-08-06-greenfield-language-and-data-plane.md` still holds: there are no production users, so there is no migration-of-users problem — only a decision about what infrastructure survives the cutover and how the new wire language replaces the old one without a long-lived dual stack. The legacy `zdev` CI controller and the third-generation UI carry coupling that would make an incremental in-place migration slower than a clean cut.

## Decision

### 1. Clean-slate cutover on `main` — preserving staging and the catalog data plane

v4 lands as a clean-slate rewrite on `main`: legacy third-generation UI code is deleted as its v4 replacement lands, with no compatibility shims, no `-v4` suffixed parallel trees, and no legacy fallback routes. Two things are explicitly **preserved**, not rebuilt:

- **Staging auto-deploy** — the existing CD lane keeps deploying every `main` merge to staging unchanged; v4 rides it.
- **The catalog database** — ingested/enriched `Bangumi`/`Point` master data in Neon is the product's accumulated asset; the cutover changes how it is served, never reloads it.

### 2. `@animichi/contract` v2 — one breaking train, no dual exports

The v4 wire language ships as `@animichi/contract` **v2**, a single breaking major: guest itinerary planning endpoints, the clean v2 chat stream, separate `transitMinutes`/`walkMinutes` on legs, ≤15-meter (`COLOCATION_RADIUS_METERS = 15`) co-location grouping semantics, ≤3 swap candidates, the 50-Point cap, and `SavedRoute`/`Itinerary`/`Point`/`Bangumi` shapes per ADR-0002 with zero legacy aliases. Old v1 exports are removed in the same train — greenfield rules forbid long-lived dual names.

### 3. Backend deep module — replace, don't layer

`workers/catalog` gains one deep module, **`CatalogItineraryPlanner`**, owning guest `Itinerary` planning end to end: ≤15-meter (`COLOCATION_RADIUS_METERS = 15`) co-location grouping, ≤3 nearby swap candidates, the transit/walk minute split, and a bounded 50-Point / 6-stop curation cap. **Deterministic `clusterId` identity is preserved**: `clusterId` remains the alphabetically-first member id that `orderPoints` and the contracts key on, exactly as the legacy `clusterByLocation` / `planItinerary` kernel defines it. What FE-T2A replaces is the legacy cap mechanism — today `planItinerary` silently drops excess clusters with `slice(0, MAX_ITINERARY_CLUSTERS)`; v4 replaces that arbitrary excess-cluster dropping with the bounded curation cap, an independent concern that never changes stable `clusterId` semantics. It is tested directly across its own interface — Replace, Don't Layer: no legacy planner kept underneath. `workers/api` exposes it through the v2 chat stream and oRPC edge routes.

### 4. The 4-Gate dedicated frontend pipeline

v4 frontend work is verified by a dedicated pipeline of four gates, bypassing the legacy `zdev` controller for this surface:

1. **Gate 1 — Static**: TypeScript 7 typecheck + type-aware oxlint (`--deny-warnings`) including the seam-guard overrides, in the package's own lane.
2. **Gate 2 — Workshop**: Storybook 11 build + interaction/a11y suite (`addon-a11y`), 0-mock by construction.
3. **Gate 3 — Unit/contract**: vitest behavior tests incl. Port Conformance Tests (production vs in-memory adapters) and `@animichi/contract` v2 schema tests.
4. **Gate 4 — Browser/staging**: Playwright — `e2e/visual` pixel-diff clusters plus the promoted `e2e/agent-discovered` Agent Bridge tests against staging (FE-T4 Tracks A and B).

### 5. Mandatory `ub-mode` engineering discipline

Every v4 ticket carries the `ub-mode` checklist verbatim in its acceptance criteria: **First Make it Work → Then Make it Right → Practice**; Data Shape First; Boundary Discipline; Subtract Before You Add; Named Constants with Units; Test Behavior Not Implementation. Clarity over ceremony; zero dead or contradictory text in merged artifacts.

### 6. Owner model routing

- **`gpt-6.3-astra high`** — all visible-UI work: pages, Storybook stories, themes, the design system, route shells (FE-T1, FE-T2B, FE-T2C, FE-T3A–D).
- **`omp + pi`** — all non-page engineering: contracts, backend deep modules, session runtime, adapters, pipelines, cleanup (FE-T0, FE-T2A, FE-T4).

## Consequences

- No dual-stack period: when v4 lands, the old surface is gone; rollback is a revert, consistent with greenfield posture and ADR-0005.
- Contract v2 is one atomic break — consumers (web, edge, agent tier) move in the same wave structure defined by the ticket DAG; nothing ships half-renamed.
- The 4-Gate pipeline is scoped to the frontend surface; it does not amend the platform-native CI principles of ADR-0006/0007/0008 for the rest of the repo — gates are composed from platform features, not hand-written orchestration.
- Model routing is a dispatch-time constraint, not a code constraint; violating it is a process failure caught at review.
- Staging remains continuously deployable throughout the campaign, so the FE-T4 staging verification tracks never depend on a big-bang release event.
