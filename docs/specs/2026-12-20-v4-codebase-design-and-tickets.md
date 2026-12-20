# V4 codebase design and 10-ticket vertical-slice DAG

- **Status**: ACCEPTED (owner 2026-12-20)
- **Date**: 2026-12-20
- **Parents**: [ADR-0012](../adr/0012-v4-washi-design-system-and-ui-foundation.md) · [ADR-0013](../adr/0013-hybrid-generative-ui-and-agent-bridge.md) · [ADR-0014](../adr/0014-clean-slate-cutover-v2-contracts-and-4gate-pipeline.md)
- **Evidence**: [spike report](../spikes/2026-12-20-v4-deps-and-ui-sdk-spike.md)
- **Language**: ADR-0002 published language everywhere — `Point`, `Bangumi`, `Itinerary`, `SavedRoute`, `Session`. Never `Spot`, `Work`, bare `Route`, or `Conversation`.

This document is the single implementation authority for the v4 frontend campaign: the problem space, the deep-module map, the port inventory, the seam-guard specification, and the 10-ticket DAG (`FE-T0` → `FE-T4`).

---

## 1. Problem space

The browser surface is being rebuilt as a **conversational itinerary workbench**: a guest (or signed-in user) talks to the Fox agent, receives a curated draft Itinerary over Points, compares and corrects it on a persistent map, walks it offline in the mountains, collects 巡礼済 check-ins, and saves it as a SavedRoute. Three hard constraints shape the architecture:

1. **The interface is partly agent-driven.** The agent must read and mutate application state through a structured control plane — not by generating load-bearing markup — while destructive operations stay user-gesture-only (ADR-0013 guardrail).
2. **Visual quality is the product.** The fourth-generation `稲荷朱紅 × 京都和紙` identity must be reviewable in isolation, in three themes × light/dark × three locales × six viewports, without a running backend.
3. **The cutover is clean-slate** (ADR-0014): no dual stacks, no `-v4` suffixes, no compatibility shims, no `src/domain/` in `apps/web`. Legacy code is deleted as its replacement lands.

The design vocabulary is the owner-approved `codebase-design` lexicon: **module** (a unit with an interface smaller than its implementation), **interface**, **implementation**, **depth** (interface small relative to hidden complexity), **seam** (the narrow boundary a module exposes), **adapter** (one implementation of a port), **leverage** (complexity hidden per unit of interface), **locality** (a change touches one module).

### Design It Twice outcome

Two alternatives were reviewed in parallel: (a) a flat feature-first tree with per-feature ad-hoc state (the third-generation status quo, extended), and (b) a fully ported hexagonal lattice with one port per infrastructure concern (13+ ports). The owner approved the **3-in-1 hybrid**: deep modules where complexity concentrates (session state machine, visual surfaces, planning), exactly five ports where genuine multi-adapter variance exists, and seven fake seams audited and killed. Rationale: alternative (a) has no seams at all, so the agent bridge, 0-mock Storybook, and offline outbox become untestable rewrites inside components; alternative (b) pays interface tax on seams with exactly one adapter forever, violating "every port justified by two or more concrete adapters".

---

## 2. Deep-module map (`apps/web`)

Thirteen legacy `apps/web/src/features/*` folders collapse into **four deep modules**. No `src/domain/` anywhere in `apps/web` — contract DTOs are the boundary types, per `docs/specs/2026-08-06-web-ui-structure-design.md`.

### 2.1 `features/itinerary-session/` — headless deep module

- **Owner model**: `omp + pi`
- **Nature**: pure TypeScript — 0 JSX, 0 CSS.
- **Seam** (the entire interface): `createItinerarySession` + `useItinerarySession` returning `{ snapshot, query, act, subscribe, dispose }` — natively isomorphic to the `@ui-sdk/react` Agent Bridge, with the `details.source === "agent"` guardrail blocking save/delete/retainExif mutations for agent-origin commands.
- **Hidden implementation** (the depth): 6-Point curation; ≤15-meter (`COLOCATION_RADIUS_METERS = 15`) co-location Point grouping; ≤3 swap candidates per Point; the 50-Point cap; separate `transitMinutes` / `walkMinutes` per leg; 6-second undo (native timer, tested with `vi.useFakeTimers()`); deterministic `Bangumi` OKLCH hue derivation; the closed 4-block Zod validation set (`WeatherRouteCompare`, `TransitWalkStrip`, `ClarifyChoiceChips`, `PointHoursNotice`); guest `IndexedDB` persistence plus the offline-mountain 巡礼済 check-in outbox; idempotent deferred Neon Auth claim on first save.

### 2.2 `features/pilgrimage-stage/` — pure-props visual deep module

- **Owner model**: `gpt-6.3-astra high`
- **Nature**: consumes only immutable `{ view: ItinerarySessionView, onCommand: (cmd) => Promise<DispatchResult> }` props. Zero network, zero storage, zero MCP imports — machine-enforced (§4).
- **Payoff**: true 0-mock Storybook 11 workshop; TanStack Start file routes stay under 25 lines; `_stage.tsx` holds the single persistent MapLibre GL 6.23 canvas across the workbench.
- **Surfaces**: `PointMapCanvas` (+ synced accessible list), `ItineraryDraftList`, `PointPostcardCompare`, and the four Tier-2 micro-block renderers.

### 2.3 `features/bangumi-directory/`

- Consolidates legacy `anime/`, `seo/`, `splash/`, `legal/`.
- Owns `/anime` catalog, `/anime/$bangumiId` with a virtualized (>30 rows) Point list, dynamic `Bangumi` hue theme adaptation, multi-select-to-chat handoff, and the legal/splash static pages.

### 2.4 `features/account/`

- Consolidates legacy `auth/`, `config/`, `settings/`.
- In-place native `<dialog>` settings (no route navigation), 44px zero-jump BYOK controls, three-theme switcher (`torii` / `sora` / `shinryoku`), Neon Auth login UI.

### 2.5 Backend deep module — `CatalogItineraryPlanner` (`workers/catalog`)

One deep module owns guest Itinerary planning end to end: ≤15-meter (`COLOCATION_RADIUS_METERS = 15`) co-location grouping, ≤3 nearby swap candidates, the transit/walk minute split, and a bounded 50-Point / 6-stop curation cap. **Deterministic `clusterId` identity is preserved**: `clusterId` remains the alphabetically-first member id that `orderPoints` and the contracts key on, exactly as the legacy `clusterByLocation` / `planItinerary` kernel defines it. What FE-T2A replaces is the legacy cap mechanism — today `planItinerary` silently drops excess clusters with `slice(0, MAX_ITINERARY_CLUSTERS)`; v4 replaces that arbitrary excess-cluster dropping with the bounded curation cap, an independent concern that never changes stable `clusterId` semantics. Tested directly across its interface — Replace, Don't Layer: the legacy planner is removed, not wrapped. Exposed through `workers/api` v2 chat stream and oRPC edge routes.

---

## 3. Ports: 5 real vs 7 killed

### 3.1 The five real outbound ports — `apps/web/src/platform/ports.ts`

Every port is justified by **two or more concrete adapters**. If a seam ever has fewer, it is demoted to a module-internal function.

| # | Port | Adapters (production ‖ test ‖ future) |
|---|---|---|
| 1 | `WorkbenchGatewayPort` | `edge-http` (oRPC + AI SDK `/v1/chat` + Neon claim) ‖ `memory` fake ‖ V1.1 MCP `callServerTool` |
| 2 | `GuestStorePort` | `indexeddb` (draft + mountain outbox) ‖ `memory` fake ‖ MCP ephemeral sandbox |
| 3 | `MapSurfacePort` | client-only dynamic-import `maplibre-gl@6.23.0`, `addLayer(itineraryLine, firstSymbolId)` with the 60fps camera kept internal ‖ headless accessible-list stub — **retires all 8 legacy `MAP_PRIMITIVE_EDGES` exemptions** |
| 4 | `ShareExportPort` | Browser Canvas 9:16 + WebShare behind the pure fail-closed `platform/share/exif-strip.ts` ‖ capture stub ‖ MCP host |
| 5 | `GeoPlatform` | `BrowserGeoAdapter` — production `navigator.geolocation` in `apps/web/src/platform/geo.ts`, **exists on `main` today** ‖ `FakeGeoAdapter` — deterministic fixed/denied coordinates for Storybook 11, Vitest, and staging QA proximity verification without hardware GPS, **delivered in FE-T2A** alongside the other four ports' in-memory adapters (satisfying the 2-adapter rule for V4) ‖ `McpDeniedGeoAdapter` — sandboxed MCP Apps iframe fallback where browser geolocation permission is unavailable, **scheduled for V1.1** |

### 3.2 The seven fake seams — audited and killed

Each of these was proposed during design review and rejected: single adapter forever, no behavioral variance, pure interface tax. They live as named constants or pure functions inside their owning module instead.

1. `ClockPort` — use native timers; tests use `vi.useFakeTimers()`.
2. `ExifStripPort` — one pure fail-closed function `platform/share/exif-strip.ts`; variance belongs in `ShareExportPort`.
3. `CurationPort` / `CoLocationPort` / `UndoPort` — pure functions inside `itinerary-session`; the rules are the module's depth, not a swappable boundary.
4. `BangumiHuePort` — deterministic OKLCH derivation; one pure function.
5. `MicroBlockRegistryPort` — the closed 4-block catalog is a static Zod registry; nothing swaps it.
6. `RouterPort` / `QueryCachePort` — TanStack Router/Query are the framework; abstracting them hides the framework, not a vendor.
7. Splitting `WorkbenchGatewayPort` into six separate client ports — one gateway, one port, three adapters; six ports would only re-shallow the seam.

### 3.3 Port Conformance Tests

Each port carries one shared behavioral contract test suite, executed against every adapter (production adapter where hermetic, in-memory fake always). Drift between the fake and the real adapter is a test failure, not a staging surprise.

---

## 4. Seam guard — `apps/web/.oxlintrc.json` (`oxlint@1.94.0`)

Machine-enforced, type-aware, `--deny-warnings`:

- `features/pilgrimage-stage/**` must not import: `fetch`, `indexedDB`, `localStorage`, `maplibre-gl`, `pmtiles`, `@neondatabase/auth`, `@orpc/*`, `@ui-sdk/*`, `@modelcontextprotocol/ext-apps`, `**/routes/**`, `**/domain/**`, or any concrete `*-adapter*` module.
- `**/domain/**` is forbidden everywhere in `apps/web`.
- `features/itinerary-session/**` must not import JSX/CSS modules (headless purity).

Violations fail lint; there are no inline suppressions (repo-wide rule: fix the code, never silence the rule).

---

## 5. The 10-ticket vertical-slice DAG

```
FE-T0 ──┬─> FE-T1 ───────────────┐
        ├─> FE-T2A ──> FE-T2B ───┼─> FE-T3A ─┐
        │            └─> FE-T2C ─┘           │
        │                    ├───────────────┼─> FE-T3B ─┐
        │                    │               └─> FE-T3C ─┼─> FE-T4
        │                    └───────────────┴─> FE-T3D ─┘
        └─ (contract v2 + ports lock everything downstream)
```

Wave 0: `FE-T0` · Wave 1: `FE-T1`, `FE-T2A` (parallel) · Wave 2: `FE-T2B`, `FE-T2C` (parallel) · Wave 3: `FE-T3A`, `FE-T3B`, `FE-T3C`, `FE-T3D` (parallel) · Wave 4: `FE-T4`.

**Every ticket carries this `ub-mode` checklist verbatim in its acceptance criteria:**

> - [ ] First Make it Work → Then Make it Right → Practice
> - [ ] Data Shape First (types/contracts before logic)
> - [ ] Boundary Discipline (no import crosses the seam guard)
> - [ ] Subtract Before You Add (deletion inventory reviewed before new code)
> - [ ] Named Constants with Units (`maxPointsPerItinerary = 50`, not bare numerals)
> - [ ] Test Behavior Not Implementation

---

### FE-T0 — V4 foundation: deps, contract v2, locked seams, tokens, seam guard, dead-code cleanup

- **Wave**: 0 · **Model**: `omp + pi` · **Depends on**: nothing
- **Scope**: latest dependency train per the spike (`typescript 7.1.2`, TanStack family, `storybook 11.0.7` + `@storybook/addon-a11y`, `ai 7.1.15` / `@ai-sdk/react 4.0.211`, `maplibre-gl 6.23.0`, `@base-ui/react 1.10.0`, `@ui-sdk/* 0.1.0-beta.26`, `@json-render/* 0.24.0`, `@modelcontextprotocol/ext-apps 2.2.0`, direct `clsx`/`tailwind-merge`); `@animichi/contract` v2 breaking train; locked `features/itinerary-session/contract.ts` and `platform/ports.ts` interface skeletons; fourth-generation `globals.css` / `v4-tokens.css` and `apps/web/AGENTS.md` updates; `.oxlintrc.json` seam-guard overrides; dead `map-spike` cleanup; the Storybook 11 `ToolbarArgType`/`defaultValue` migration fix recorded in the spike.
- **Acceptance**: Gates 1–3 green; contract v2 has zero v1 dual exports; seam guard demonstrably fails a planted violation in CI; spike keep/delete inventory reconciled; `ub-mode` checklist above.

### FE-T1 — Storybook 11 workshop and primitive gallery

- **Wave**: 1 · **Model**: `gpt-6.3-astra high` · **Depends on**: FE-T0
- **Scope**: Storybook 11.0.7 workshop — toolbar matrix 3 themes (`torii`/`sora`/`shinryoku`) × Light/Dark × ja/zh/en × 6 viewports, `@storybook/addon-a11y` wired; Base UI / `@ui-sdk` 8-state primitives gallery (rest/hover/active/focus/disabled/loading/error/empty); Runtime Tokens gallery documenting every `v4-tokens.css` custom property with visual swatches.
- **Acceptance**: `build-storybook` green in Gate 2; a11y panel clean on the gallery; every primitive story is 0-mock; `ub-mode` checklist.

### FE-T2A — Backend `CatalogItineraryPlanner` v2 + headless `itinerary-session` runtime

- **Wave**: 1 · **Model**: `omp + pi` · **Depends on**: FE-T0
- **Scope**: `workers/catalog` deep module `CatalogItineraryPlanner` (guest Itinerary planning, ≤15-meter (`COLOCATION_RADIUS_METERS = 15`) co-location grouping, ≤3 swap candidates, transit/walk split, bounded 50-Point / 6-stop curation cap replacing the legacy silent `slice(0, MAX_ITINERARY_CLUSTERS)` excess-cluster drop — while **preserving deterministic `clusterId` identity** as the alphabetically-first member id that `orderPoints` and contracts key on — Replace, Don't Layer); `workers/api` v2 chat stream and oRPC exposure; screenshot Point recognition path on the v2 stream; headless `features/itinerary-session/` runtime implementing the locked contract (`snapshot/query/act/subscribe/dispose`, 6-Point curation, 6-second undo, deterministic Bangumi hue, 4-block Zod validation, IndexedDB guest persistence + offline outbox, idempotent deferred claim); the five platform adapters incl. in-memory fakes; Port Conformance Tests.
- **Acceptance**: conformance suites green against both real and memory adapters; module tests exercise `CatalogItineraryPlanner` across its interface only; `vi.useFakeTimers()` covers undo; `ub-mode` checklist.

### FE-T2B — Three pure-props Tier-1 surfaces

- **Wave**: 2 · **Model**: `gpt-6.3-astra high` · **Depends on**: FE-T2A
- **Scope** (inside `features/pilgrimage-stage/`): `PointMapCanvas` with synchronized accessible-list fallback; `ItineraryDraftList` with ≤3 swap candidates per Point and 6-second undo UX; `PointPostcardCompare` with 44px slider, offline 巡礼済 hanko stamp, 9:16 EXIF-stripped share through `ShareExportPort`. All with 0-mock Storybook 11 stories covering the 8 states.
- **Acceptance**: zero forbidden imports (seam guard); stories render purely from `{view, onCommand}` fixtures; pixel-baseline screenshots recorded for FE-T4 Track A; `ub-mode` checklist.

### FE-T2C — Four Zod-validated micro-blocks + `DeferredAuthDrawer`

- **Wave**: 2 · **Model**: `gpt-6.3-astra high` · **Depends on**: FE-T2A
- **Scope**: `@json-render/react` catalog of exactly four Kyoto-washi micro-blocks — `WeatherRouteCompare`, `TransitWalkStrip`, `ClarifyChoiceChips`, `PointHoursNotice` — each Zod-validated, invalid payloads falling back to plain text; save-triggered `DeferredAuthDrawer` (native `<dialog>`, Neon Auth magic-link) wired to the idempotent claim; 0-mock Storybook stories.
- **Acceptance**: schema-rejection stories prove fail-closed rendering; drawer flows covered in interaction tests; `ub-mode` checklist.

### FE-T3A — `/chat` desktop progressive 3-pane workbench

- **Wave**: 3 · **Model**: `gpt-6.3-astra high` · **Depends on**: FE-T2B, FE-T2C
- **Scope**: desktop Option 1 progressive three-pane workbench (conversation / draft / map) wired to `ItinerarySession`; Fox guidance states; chat stream rendering Tier-2 blocks inline; `_stage.tsx` composition keeping the single persistent canvas alive across navigation within the workbench.
- **Acceptance**: route file ≤25 lines beyond composition imports; full keyboard path through the panes; agent-bridge `act` round-trip demonstrably updates the draft pane; `ub-mode` checklist.

### FE-T3B — Mobile welcome + `/walk/$id` field mode

- **Wave**: 3 · **Model**: `gpt-6.3-astra high` · **Depends on**: FE-T2B
- **Scope**: mobile 0.9s over-shoulder Senbon Torii logo convergence welcome animation; `/walk/$id` field compare experience — `PointPostcardCompare` in field posture, offline 巡礼済 hanko with outbox enqueue when connectivity drops (mountain scenario), replay on reconnect.
- **Acceptance**: animation timing mocked-clock tested; offline hanko round-trip proven in an interaction test with faked connectivity; `ub-mode` checklist.

### FE-T3C — Responsive `_stage.tsx` shell, settings dialog, `/routes` library

- **Wave**: 3 · **Model**: `gpt-6.3-astra high` · **Depends on**: FE-T2B
- **Scope**: responsive `_stage.tsx` shell across the 6 viewports; in-place native `<dialog>` settings with 44px zero-jump BYOK controls; three-theme switcher with no flash-of-wrong-theme; `/routes` SavedRoute library list.
- **Acceptance**: theme switch is a token swap with zero layout shift measured in story interaction; settings never navigates away; `ub-mode` checklist.

### FE-T3D — `Bangumi` directory: `/anime`, `/anime/$bangumiId`, `/routes/$savedRouteId`

- **Wave**: 3 · **Model**: `gpt-6.3-astra high` · **Depends on**: FE-T2B
- **Scope** (`features/bangumi-directory/`): `/anime` Bangumi catalog; `/anime/$bangumiId` with virtualized (>30 rows) Point directory, dynamic Bangumi-hue theme adaptation, and multi-select handoff into the chat workbench; `/routes/$savedRouteId` train+walk timetable view rendering per-leg `transitMinutes`/`walkMinutes`.
- **Acceptance**: virtualization proven at >30 rows with stable scroll restoration; hue adaptation is deterministic for a fixed `bangumi_id`; `ub-mode` checklist.

### FE-T4 — Staging verification and legacy retirement

- **Wave**: 4 · **Model**: `omp + pi` · **Depends on**: FE-T3A–D
- **Scope**:
  - **Track A**: staging Neon Auth real-login smoke; `e2e/visual` pixel-diff clusters over the recorded baselines.
  - **Track B**: multimodal AI QA; `@ui-sdk` Agent Bridge exercised end-to-end; 4 promoted `e2e/agent-discovered` tests running against staging.
  - **Retirement**: final deletion of any remaining legacy third-generation UI files and the `animal-island-ui-tailwind` dependency/aliases; reconciliation of the spike keep/delete inventory to zero residue.
- **Acceptance**: both tracks green on staging in Gate 4; `grep` for legacy identifiers (`animal-island`, retired stylesheet names, `Spot`-prefixed components) returns empty outside archived docs; `ub-mode` checklist — final Practice pass over the whole surface.

---

## 6. Verification architecture (the 4-Gate pipeline, per ADR-0014)

| Gate | Content | Runs |
|---|---|---|
| 1 — Static | TS 7 typecheck + type-aware oxlint `--deny-warnings` + seam guard | every ticket |
| 2 — Workshop | Storybook build + interaction/a11y | FE-T1 onward |
| 3 — Unit/contract | vitest behavior tests, Port Conformance, contract v2 schemas | every ticket |
| 4 — Browser/staging | Playwright `e2e/visual` pixel-diff + promoted `e2e/agent-discovered` | FE-T4 |

## 7. Non-goals

- No `src/domain/` in `apps/web` — ever. Contract DTOs are the boundary types.
- No MCP runtime inside components; host integration stays at the pure-props boundary until V1.1.
- No production traffic migration plan — greenfield; rollback is a revert.
- No changes to the CD platform principles (ADRs 0006–0011); the 4-Gate pipeline composes platform features.
