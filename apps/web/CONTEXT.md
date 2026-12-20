# Web (UI)

Browser surface only (TanStack Start). **Does not own** pilgrimage master data or SavedRoute authority.
V4 architecture authority: `docs/specs/2026-12-20-v4-codebase-design-and-tickets.md` with ADR-0012 / ADR-0013 / ADR-0014.

## Domain model?

**No.** There is **no** `src/domain/` — forbidden everywhere in `apps/web`, machine-enforced in `apps/web/.oxlintrc.json` once FE-T0 lands the seam guard (planned constraint per ADR-0012; until FE-T0 merges the ban is by convention and review). No DDD aggregate layer for Point / Bangumi / Itinerary / SavedRoute.

- **Contract DTOs** (`@animichi/contract` v2) are the published wire language at the API boundary.
- Rules and persistence live in Catalog / Users / Agent; UI state lives inside `features/itinerary-session/`.

## Language (wire / UI)

Published terms only, in code identifiers: **Point**, **Bangumi**, **Itinerary**, **SavedRoute**, **Session** (chat). Never `Spot`, `Work`, bare `Route`, `Conversation`. Surface names: `PointMapCanvas`, `ItineraryDraftList`, `PointPostcardCompare`, `PointHoursNotice`, `WeatherRouteCompare`, `TransitWalkStrip`, `ClarifyChoiceChips`. Product copy may stay localized.

## V4 deep modules (no `-v4` suffixes, no legacy remnants after FE-T4)

| Module | Nature |
|---|---|
| `features/itinerary-session/` | **Headless deep module** — pure TS, 0 JSX/0 CSS. Seam: `createItinerarySession`/`useItinerarySession` → `{ snapshot, query, act, subscribe, dispose }` (Agent-Bridge isomorphic; `details.source === "agent"` blocks save/delete/retainExif). Hides curation (6 Points), ≤15-meter (`COLOCATION_RADIUS_METERS = 15`) co-location grouping, ≤3 swaps, 50-Point cap, `transitMinutes`/`walkMinutes`, 6s undo, Bangumi OKLCH hue, closed 4-block Zod validation, IndexedDB guest store + offline 巡礼済 outbox, deferred Neon Auth claim. |
| `features/pilgrimage-stage/` | **Pure-props visual deep module** — only immutable `{ view: ItinerarySessionView, onCommand }` props; zero network/storage/MCP imports (lint-enforced); enables 0-mock Storybook and <25-line file routes. |
| `features/bangumi-directory/` | `/anime` catalog + `/anime/$bangumiId` virtualized Point directory + dynamic Bangumi theme; consolidates legacy `anime`/`seo`/`splash`/`legal`. |
| `features/account/` | Native `<dialog>` settings, 44px BYOK, 3 themes (`torii`/`sora`/`shinryoku`); consolidates legacy `auth`/`config`/`settings`. |

## The five real outbound ports — `platform/ports.ts`

Every port justified by 2+ concrete adapters; seven fake single-adapter seams were audited and killed (see spec §3.2).

| Port | Adapters |
|---|---|
| `WorkbenchGatewayPort` | edge-http (oRPC + AI SDK `/v1/chat` + Neon claim) ‖ `memory` fake ‖ V1.1 MCP `callServerTool` |
| `GuestStorePort` | `indexeddb` (draft + mountain outbox) ‖ `memory` fake ‖ MCP ephemeral sandbox |
| `MapSurfacePort` | dynamic-import `maplibre-gl@6.23.0` ‖ headless accessible-list stub |
| `ShareExportPort` | Browser Canvas 9:16 + WebShare behind fail-closed `platform/share/exif-strip.ts` ‖ capture stub ‖ MCP host |
| `GeoPlatform` | `BrowserGeoAdapter` (`navigator.geolocation` in `platform/geo.ts`, exists on `main` today) ‖ `FakeGeoAdapter` (deterministic fixed/denied coordinates for Storybook/Vitest/staging QA, delivered in FE-T2A) ‖ `McpDeniedGeoAdapter` (sandboxed MCP iframe fallback, scheduled for V1.1) |

## Owns / does not own

| Owns | Does not own |
|---|---|
| Pages, features, SSR shell | Catalog ingest / Itinerary algorithms (Catalog `CatalogItineraryPlanner`) |
| Client transport + MSW against contract v2 | Users persistence authority |
| Neon Auth **client** (login UI, deferred claim drawer) | JWT verification for users worker |
| 4-block micro-block Zod catalog | Free-form generative markup |
