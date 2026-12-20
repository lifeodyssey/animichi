# ADR-0012 · V4 washi design system and UI foundation

**Status**: ACCEPTED (owner 2026-12-20)
**Scope**: `apps/web` fourth-generation visual identity, primitive libraries, Storybook workshop, and the deep-module seam architecture they live in.
**Supersedes**: the third-generation `animal-island-ui-tailwind` foundation (deleted by FE-T4).
**Relationship**: keeps [ADR-0001](0001-map-stack-maplibre-protomaps.md) (MapLibre GL + Protomaps PMTiles unchanged) and enforces [ADR-0002](0002-published-language-point-bangumi-itinerary.md) strictly in every new identifier. Implementation detail: `docs/specs/2026-12-20-v4-codebase-design-and-tickets.md`.

**Effective authority / cutover**: ADR-0012 is accepted as the V4 target visual and architectural authority. It takes effect in `apps/web` once **FE-T0** lands the V4 tokens and updates `apps/web/AGENTS.md`. Until FE-T0 merges, the existing `apps/web/AGENTS.md` remains authoritative for the legacy third-generation code on `main`; `animal-island-ui-tailwind` and the third-generation stylesheets are retired only as the Wave 3/4 cutover completes (final sweep in FE-T4).

## Context

The third-generation UI accumulated across `animal-island-ui-tailwind`, scattered page stylesheets (`chat.css`, `shiori.css`, `settings.css`, …), and thirteen legacy `apps/web/src/features/*` folders. There is no shared primitive layer with a tested interaction contract, no single visual token authority, and no workshop where a UI surface can be built and reviewed without a live backend. Meanwhile the product direction (conversational itinerary workbench with agent-originated UI) needs primitives that an agent can drive programmatically, not just styled divs.

The empirical spike `docs/spikes/2026-12-20-v4-deps-and-ui-sdk-spike.md` measured the candidate stack on this repository: TypeScript 7.1.2, Tailwind v4.3.5, Storybook 11.0.7, Base UI 1.10.0, `@ui-sdk/react 0.1.0-beta.26`, `@json-render/react 0.24.0`, `@modelcontextprotocol/ext-apps 2.2.0`, and `maplibre-gl 6.23.0` all passed the repository's real gates (typecheck, type-aware oxlint, Vite build 2.42 MB / 689 kB gzip, Storybook build 1164 modules). No request was made to any upstream service.

## Decision

### 1. Fourth-generation visual identity: 稲荷朱紅 × 京都和紙

The visual identity is **vermilion-lacquer red (稲荷朱紅) ink on Kyoto washi paper**: warm paper backgrounds, vermilion accents, ink-dark foregrounds, three seasonal themes (`torii`, `sora`, `shinryoku`). Tokens are authored once in `apps/web/src/styles/globals.css` `:root` (plus `v4-tokens.css` for runtime-switched values), exposed to Tailwind v4 through `@theme inline`, and governed by `.claude/rules/css.md` (no hardcoded hex in components; tokens only; dark mode is a token swap, never a variant fork).

### 2. Primitive and bridge libraries

- **Base UI 1.10.0** (`@base-ui/react`) for general accessible application primitives (dialog, popover, toggle, tabs), replacing the retired shadcn/animal-island layer. Parts compose with Tailwind v4 utilities — verified in the spike specimen.
- **`@ui-sdk/react 0.1.0-beta.26`** (+ `@ui-sdk/core`) for unstyled behavior primitives and the **Agent Bridge** (`createAgent()` exposing `snapshot()`, `query()`, `act()`), with the `details.source === "agent"` guardrail in application callbacks so agent-originated mutations are observable and cancellable (save/delete/retainExif are blocked for agent-origin commands).
- **`@json-render/react 0.24.0`** (+ `@json-render/core`) for Zod-validated generative micro-blocks only — see ADR-0013.
- **`@modelcontextprotocol/ext-apps 2.2.0`** is kept at the pure-props boundary (`McpUiHostContext` types) — no MCP runtime inside components.
- **`maplibre-gl 6.23.0`** per ADR-0001, upgraded; engine reached only through the `MapSurfacePort` adapter, dynamic-imported client-only.

### 3. Storybook 11.0.7 as the 0-mock visual workshop

Storybook 11.0.7 with `@storybook/react-vite` and `@storybook/addon-a11y` is the workshop where every visual surface is built first. Toolbar matrix: 3 themes × Light/Dark × ja/zh/en × 6 viewports. Because `features/pilgrimage-stage/` consumes only pure props, stories are **true 0-mock**: no network, no storage, no module mocking. The spike recorded a migration change: `ToolbarArgType` in Storybook 11 no longer accepts `defaultValue`, so `.storybook/preview.tsx` drops those two properties (FE-T0/FE-T1).

### 4. 3-in-1 hybrid deep-module architecture in `apps/web`

Thirteen legacy `apps/web/src/features/*` folders collapse into four clean deep modules — no `-v4` temporary suffixes, no `src/domain/` anywhere in `apps/web` (unchanged from `docs/specs/2026-08-06-web-ui-structure-design.md`):

1. `features/itinerary-session/` — headless deep module (pure TypeScript, 0 JSX, 0 CSS). Single external seam: `createItinerarySession` / `useItinerarySession` returning `{ snapshot, query, act, subscribe, dispose }`, natively isomorphic to the `@ui-sdk/react` Agent Bridge contract. Hides: 6-Point curation, ≤15-meter (`COLOCATION_RADIUS_METERS = 15`) co-location grouping, ≤3 swap candidates, the 50-Point cap, separate `transitMinutes`/`walkMinutes`, 6-second undo, deterministic `Bangumi` OKLCH hue, the closed 4-block Zod validation set, guest `IndexedDB` persistence with the offline-mountain 巡礼済 check-in outbox, and idempotent deferred Neon Auth claim.
2. `features/pilgrimage-stage/` — pure-props visual deep module. Consumes only immutable `{ view: ItinerarySessionView, onCommand: (cmd) => Promise<DispatchResult> }` props; zero network, zero storage, zero MCP imports. This is what makes Storybook 0-mock and keeps TanStack Start file routes under 25 lines (`_stage.tsx` owns the single persistent MapLibre canvas).
3. `features/bangumi-directory/` — consolidates legacy `anime/`, `seo/`, `splash/`, `legal/`: `/anime` catalog, `/anime/$bangumiId` virtualized (>30) Point list, dynamic `Bangumi` theme adaptation.
4. `features/account/` — consolidates legacy `auth/`, `config/`, `settings/`: in-place native `<dialog>` settings, 44px zero-jump BYOK, three-theme switcher.

**Exactly five outbound ports** in `apps/web/src/platform/ports.ts`, each justified by two or more concrete adapters:

| Port | Adapters |
|---|---|
| `WorkbenchGatewayPort` | edge-http (oRPC + AI SDK `/v1/chat` + Neon claim) ‖ `memory` fake ‖ V1.1 MCP `callServerTool` |
| `GuestStorePort` | `indexeddb` (draft + mountain outbox) ‖ `memory` fake ‖ MCP ephemeral sandbox |
| `MapSurfacePort` | client-only dynamic-import `maplibre-gl@6.23.0` with `addLayer(itineraryLine, firstSymbolId)`, 60fps camera kept internal ‖ headless accessible-list stub — **retires all 8 legacy `MAP_PRIMITIVE_EDGES` exemptions** |
| `ShareExportPort` | Browser Canvas 9:16 + WebShare behind the pure fail-closed `platform/share/exif-strip.ts` ‖ capture stub ‖ MCP host |
| `GeoPlatform` | `BrowserGeoAdapter` — production `navigator.geolocation` in `apps/web/src/platform/geo.ts`, **exists on `main` today** ‖ `FakeGeoAdapter` — deterministic fixed/denied coordinates for Storybook 11, Vitest, and staging QA proximity verification without hardware GPS, **delivered in FE-T2A** alongside the other four ports' in-memory adapters (satisfying the 2-adapter rule for V4) ‖ `McpDeniedGeoAdapter` — sandboxed MCP Apps iframe fallback where browser geolocation permission is unavailable, **scheduled for V1.1** |

**Seven fake single-adapter seams are audited and killed** — they are named constants and pure functions inside their modules, not ports: `ClockPort`, `ExifStripPort`, `CurationPort`/`CoLocationPort`/`UndoPort`, `BangumiHuePort`, `MicroBlockRegistryPort`, `RouterPort`/`QueryCachePort`, and any split of `WorkbenchGatewayPort` into six separate client ports.

### 5. Machine-enforced seam guard

`apps/web/.oxlintrc.json` (`oxlint@1.94.0`, type-aware) forbids `features/pilgrimage-stage/**` from importing `fetch`, `indexedDB`, `localStorage`, `maplibre-gl`, `pmtiles`, `@neondatabase/auth`, `@orpc/*`, `@ui-sdk/*`, `@modelcontextprotocol/ext-apps`, `**/routes/**`, `**/domain/**`, or concrete `*-adapter*` modules; and forbids `**/domain/**` everywhere in `apps/web`. Paired **Port Conformance Tests** run each port's production and in-memory adapters against one shared behavioral contract, so the fakes cannot drift.

## Consequences

- One token authority; third-generation stylesheets and `animal-island-ui-tailwind` are deleted, not shimmed (FE-T4 is the final sweep).
- Visual iteration happens in Storybook without a backend; route files shrink below 25 lines because composition logic lives in `itinerary-session` and rendering in `pilgrimage-stage`.
- The seam guard is enforced by lint, not by review memory; violations fail `make check-full`.
- The MapLibre stack decision of ADR-0001 stands — only the consumption boundary changes (engine hidden behind `MapSurfacePort`).
- All new identifiers use the ADR-0002 published language (`Point`, `Bangumi`, `Itinerary`, `SavedRoute`, `Session`); legacy names like `Spot`-prefixed components do not appear in any v4 module.
- Beta risk on `@ui-sdk/react 0.1.0-beta.26` is accepted with a mitigation: first production use requires the focused Storybook interaction suite and staging Agent Bridge checks (FE-T4 Track B) before the bridge becomes a dependency of the core route flow.
