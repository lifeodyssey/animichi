# apps/web — AGENTS.md

TanStack Start app replacing the retired Next.js frontend at cutover. `/` is a responsive doorway:
it serves a minimal indexable summary and keeps desktop visitors on the clickable doorway. A mobile
visitor is handed to `/chat` once the arrival rule (`src/features/splash/index-arrival.ts`) has its
answer: the auth probe, and for a signed-in visitor the saved-route read too. A **signed-in**
visitor stays on `/` when a route is saved or the read failed (that page offers the retry), and `/`
is then the home of their routes (`src/features/my-routes/`).
Root guide: `../../AGENTS.md`.

## Design authority: 4th-gen 稲荷朱紅 × 京都和紙 + the v4 deep-module seams (FE-T0)

The **4th-generation `稲荷朱紅 × 京都和紙` design system** (Inari vermilion on Kyoto washi
paper) is the active design authority for all NEW v4 work, superseding the 3rd-gen
`animal-island-ui` direction-E ramp. Its tokens live in `src/styles/v4-tokens.css` — exact
owner-locked OKLCH channels, light `torii` default, `[data-palette="sora"]` /
`[data-palette="shinryoku"]` alternates, `[data-appearance="dark"]` night, per-Bangumi dynamic
hue (`--bangumi-hue` → `.bg-bangumi`), the double-ring focus contract, two font families only
(no third mono face — `tabular-nums`), the 3-step rem body scale, and asymmetric motion
(240ms enter / 170ms exit / 0ms instant) — exposed as semantic utilities (`bg-washi`,
`bg-surface`, `bg-surface-subtle`, `text-ink`, `text-ink-secondary`, `bg-inari`, `text-on-inari`,
`border-hairline`, `border-separator`, `bg-positive`, `bg-negative`, …) through `@theme inline`.
The legacy `--color-*` ramp in `globals.css` and `animal-island-ui-tailwind` remain ONLY while
the remaining legacy pages are retired in Waves 3/4; new v4 code consumes the v4 utilities.

The v4 architecture is the **3-in-1 deep-module seam** design, locked in FE-T0:

1. `src/features/itinerary-session/contract.ts` — the itinerary Session's deep-module boundary:
   immutable `ItinerarySessionView`, the `ItineraryCommand`/`ItineraryQuery` discriminated
   unions, and the small `ItinerarySession` interface (`snapshot`/`query`/`act`/`subscribe`/
   `dispose`). Type-only: no JSX, no CSS, no React import, so the Stage implementation and the
   host adapters compile against it alone and evolve in parallel.
2. `src/platform/ports.ts` — the five real outbound ports bundled as `V4RuntimePorts`:
   `WorkbenchGatewayPort`, `GuestStorePort`, `MapSurfacePort`, `ShareExportPort`, `GeoPlatform`.
   A port exists only where two or more real adapters implement it; single-consumer conveniences
   (clock, EXIF stripping, curation) are functions, never ports.
3. `@animichi/contract`'s v2 schemas (`packages/contract/src/v2/`) — the bounded wire shapes the ports and the Session
   share (`MicroBlockSchema`, the `SessionStreamPartV2` discriminated union, the guest
   Itinerary/swap/check-in shapes), in exact ADR-0002 vocabulary (`Point`, `Bangumi`,
   `Itinerary`, `SavedRoute`, `Session`).

`apps/web/.oxlintrc.json` machine-enforces the seams: `pilgrimage-stage` may never import
transport, storage, geolocation, MapLibre, host SDKs, routes, or concrete adapters, and no
src/domain tree may exist anywhere in the app. Engineering discipline is **`ub-mode`**
(First Make it Work → Then Make it Right → Practice): data shape first with illegal states
unrepresentable, boundary validation once in `@animichi/contract`, named constants with
explicit units (`MAX_ITINERARY_POINTS`, `CURATED_STOP_LIMIT`, `COLOCATION_RADIUS_METERS`,
`MAX_SWAP_CANDIDATES`, `UNDO_WINDOW_MS`), subtract before you add, and behavioral tests for
every boundary schema.

## Commands (from `apps/web/`)

- `pnpm run dev` — Vite dev server.
- `pnpm run build` — Vite/Nitro Cloudflare build; emits `.output/server/index.mjs` + public assets.
- `pnpm test` — Vitest unit suite with Istanbul coverage.
- `pnpm run test:integration` — build-output and Wrangler dry-run integration checks.
- `pnpm run typecheck` — TypeScript 7 `tsc --noEmit`.
- `pnpm run lint:oxlint` — type-aware oxlint with warnings denied.
- `pnpm run preview` — `wrangler dev` against the built `.output` entry.

## Conventions

- TanStack file routes live in `src/routes/`; create the router in `src/router.tsx`.
- Keep production functions at ≤10 lines and tests at ≤50. `apps/web/.oxlintrc.json` owns both
  limits and extends the root strict, type-aware config.
- **[Legacy 3rd-gen reference — retained only until FE-T4 retires `animal-island-ui-tailwind`;
  new v4 work follows the design authority at the top of this file]** —
  **CSS is Tailwind v4 utilities first** — no new hand-written page CSS files; use the
  `tailwind-design-system` skill (user scope) for Tailwind work. Semantic tokens live
  once in `src/styles/globals.css` `:root` and are exposed to utilities via `@theme inline`
  (`bg-ground`, `text-ground-ink`, …); night variants use the `@custom-variant night` selector
  declared in `globals.css`. The legacy per-page stylesheets (`chat.css`, `shiori.css`, …)
  shrink as pages are rebuilt in the 2026-08-29 direction-E redesign.
- **[Legacy 3rd-gen reference — same retirement scope as above]** —
  **UI styling comes from `animal-island-ui-tailwind`'s CSS class layer**
  (`animal-btn`, `animal-input-wrapper`, `animal-card`, …; already global via the
  `style/core` import in `globals.css`). React components come only through the
  subpath specifiers `animal-island-vite.ts` aliases onto the package's per-component
  `dist/es/components/<Name>/<Name>.js` files (the package's `exports` declares no such
  subpaths; `vite.config.ts` and `vitest.config.ts` load the aliases) —
  `animal-island-ui-tailwind/button` (`Button`), `/input`
  (`Input`), `/checkbox` (`Checkbox`), `/cursor` (`Cursor`), `/radio` (`Radio`), `/select` (`Select`), `/switch` (`Switch`);
  their type shims live in `src/env.d.ts`. A new component needs both an alias and a shim.
  Do NOT import the package's main JS entry: it vendors its own `react-dom` under
  `node_modules/animal-island-ui-tailwind/dist/es/node_modules`, built for a different React than the one `package.json` installs,
  and loading it crashes ("Incompatible React versions"). Where no aliased
  component exists, mirror the class structure its components render; retheme
  via `--animal-*` custom properties on a wrapper.
  `node_modules/animal-island-ui-tailwind/AI_USAGE.md` documents the design
  grammar (its HARD RULES are binding: never override the 3D press shadow, etc.).
  - Pitfall: the package ships its own compiled Tailwind, so its plain utilities
    (`.hidden`, `.flex`, `.grid`, …) land in our shared `@layer utilities` AFTER our
    variant rules and beat them. Never pair a plain utility the package also
    defines with a responsive/state variant (`hidden md:block` breaks); use
    arbitrary properties instead (`[display:none] md:[display:block]`).
- **[Legacy 3rd-gen reference — same retirement scope as above]** —
  Visual direction is **E · 绿底动森** (2026-08-29, user-approved comp): leaf-green ground
  `#6eb68e` + leaf tile, cream cards, teal `#19c8b9` interaction, gold `#f5c31c` CTA, brown
  `#827157` text. Mascot = flat fox set in `public/images/mascot/` (fox-peek/fox-cheer/fox-lying).
  Product truth for design work lives in `apps/web/PRODUCT.md` (impeccable).
- Use semantic tokens from `src/styles/globals.css`; alignment tests pin the Animal Island token
  layer.
- Keep legacy and rebuild E2E origins separate until cutover: `E2E_WEB_BASE_URL` targets this app.

## API layer (`src/api/`)

- Transport is oRPC `OpenAPILink` (the catalog/users Workers run `OpenAPIHandler`, not RPC).
  `clients.ts` exposes separate `createCatalogClient` / `createUsersClient` factories — each has its
  own base URL and forwards cookie/`Authorization` headers from the per-call `ApiClientContext`.
- `routePlanning()` (`orpc.ts`, contract `routePlanningContract`) is the third client: the gateway's
  signed-in itinerary door `POST /v1/itinerary`, on the gateway origin (`api.agentUrl` or the served
  origin), with the session's Bearer token like `users()`. The catalog's own `/catalog/itinerary` is
  private and never called from the browser.
- `/routes/$routeId` is `ssr: false`: the session lives in the browser (a Worker has no cookie jar),
  so its loader runs there. A visitor the gateway refuses with 401/403 sees "sign in to see this
  route" with the login (`RouteSignInRequired`, returning to the same route and `?hl=` language),
  not the error page — at the saved-routes read (loader) and at a later plan request after the
  login expired (the error page recognises the refusal and forgets the cached reads).
  `e2e/web-route-sign-in.spec.ts` opens the route by URL for both visitors, which is what guards
  `ssr: false`.
- `orpc.ts` wraps clients in `@orpc/tanstack-query` utils with disjoint key prefixes
  (`["catalog", …]` / `["users", …]`); consume them via query hooks in `src/api/hooks/` — UI never
  touches the transport directly (dependency points inward: component → hook → client).
- `config.ts` resolves per-service base URLs and the absolute origin: `location.origin` in the
  browser; on the server, the runtime-config field `api.siteOrigin` (#1013) when set, else the SSR
  request's own origin (`getRequestUrl`), and it throws when neither exists rather than fall back to
  a relative base. `query-client.ts` builds a fresh `QueryClient`; `getRouter`
  creates one per request and `setupRouterSsrQueryIntegration` wires dehydrate/hydrate (no cross-request leak,
  no double fetch).
- MSW has two swimlanes (`tests/msw/`): `node.ts` (`setupServer`, component/loader unit tests),
  `browser.ts` (`setupWorker`, client-navigation tests). SSR is deliberately NOT covered by MSW —
  it is validated against a real local Worker + backend at the G1 gate. Handlers never hand-write
  JSON: `contract-handler.ts` `parse()`s requests and responses against the `@animichi/contract`
  zod schemas and builds oRPC-typed error envelopes.

## Dependency direction (UI → features → clients/platform; never reverse)

- One-way layering, enforced by the unit suite rather than a lint plugin:
  `tests/unit/state-ownership/architecture.test.ts` (#1009) scans the whole `src/` tree and fails
  on a reverse or cross-feature deep import:
  1. `src/routes/` and `src/components/` — UI. May import features, `src/api/hooks/`, `src/lib/`.
  2. `src/features/*/` — feature units. May import `src/api/` clients/hooks, `src/lib/`,
     `src/platform/`. No runtime imports from other features' internals — share via `src/lib/`
     or `src/api/hooks/`. **Exempt edges** (`tests/unit/state-ownership/gate-policy.ts`): the
     shared map primitives — chat maps reuse the `src/features/bubble-map/` geometry/controller,
     and bubble-map mounts the shared maplibre adapter; the shared map style itself completed
     the #842 `src/lib/map/` extract in FE-T0, retiring the map-spike demo that was its other
     consumer — and the `src/features/auth/ui` login wall, which
     any feature may import.
  3. `src/api/` (transport + hooks) · `src/lib/` (pure utilities) · `src/platform/` — never import
     UI or features. Nothing may reverse this order.
- A feature owns everything it needs under `src/features/<feature>/` — components/, hooks, and a
  `lib/` subfolder for pure logic. `src/lib/` is reserved for cross-cutting/platform-adjacent
  utilities (auth, byok, turnstile); it must never hold a feature's code twice.
- Chat is single-homed (consolidated in #842): its pure logic lives in
  `src/features/chat/lib/` — do NOT recreate a `chat` directory under `src/lib/`.
- `route-detail` is single-homed too: `src/features/route-detail/` holds its components, hooks and
  `lib/` — do NOT recreate a `route-detail` directory under `src/lib/` or `src/components/`.
- A saved route's plan (map and stops) is drawn by the chat route card's own parts
  (`src/features/chat/components/SavedRoutePlan.tsx`). Neither feature imports the other: the route
  file `src/routes/routes/$routeId.tsx` hands the plan to `RouteDetailView` as its children.

## Key files + entrypoints

- `src/routes/__root.tsx` — document shell, metadata, error/not-found wiring.
- `src/routes/index.tsx` → `src/features/seo/DoorwaySummary.tsx` — the served `/` body.
- `src/routes/settings.tsx` + `src/features/account/` + `src/components/stage-shell/` — settings
  is an in-place Base UI dialog (`features/account/SettingsDialog`, pure props) hosted by
  `components/stage-shell/SettingsDialogHost` (the one composition layer owning storage, probe,
  theme and auth effects); `/settings` deep-links the same dialog. `components/stage-shell/` also
  owns the responsive `StageShell` (desktop top rail, mobile bottom nav) mounted by the `_stage`
  pathless layout, and the `/routes` SavedRoute library host. The legacy `components/settings/`
  page is retired.
- `src/components/NotFound.tsx` — branded 404; with `RootError.tsx`, the outermost error page, it
  stands outside every route and takes its language from `src/i18n/page-locale.tsx`.
- `src/router.tsx` — TanStack router factory.
- `vite.config.ts` — TanStack Start/Nitro/React build composition.
- `wrangler.jsonc` — `.output/server/index.mjs` Worker entry + static asset binding.
- `tests/unit/` · `tests/integration/build-output.test.ts` — unit and emitted-bundle contracts.

## Auth is browser-only (`src/lib/auth/`)

- `neon-auth.ts` is the port. The browser binds it to `neon-auth-client.ts` (the official
  `@neondatabase/auth` SDK) through a dynamic import; SSR binds it to `signed-out-session.ts`.
- **Never import `@neondatabase/auth` from anything the server graph can reach.** The SDK mints a
  BroadcastChannel tab id with `crypto.randomUUID()` at module scope, and workerd evaluates every
  module top level outside an I/O context — even for a dynamic import from inside a handler — so
  the SDK reaching the server graph makes the Worker answer 500 to *every* request, static assets
  included. Wrangler's esbuild pass used to mask this by inlining dynamic imports into lazy
  initialisers; main CD promotes Nitro's prebuilt chunks with `--no-bundle`, which does not.
- Three things hold that line: the `client-only` marker in `neon-auth-client.ts`,
  `importProtection` in `vite.config.ts` (build fails, naming the import chain), and the sourcemap
  assertion in `tests/integration/build-output.test.ts` (the artifact itself is checked).
- A Worker has no cookie jar, so SSR never had a session to read anyway. `AuthStatus` models
  `"pending"` as a first-class state and `/` renders the anonymous doorway until the client answers.

## Native chat recovery

Chat uses the official AI SDK transport to consume the native Pi snapshot/live stream. Response
headers publish the session address immediately; a page return uses the read-only conversation
stream GET, without resubmitting model input or credentials. Native operation IDs pair visible
assistant snapshots with history; headers alone never hide an existing answer. Heartbeat bytes
renew the idle watchdog, so a healthy silent turn has no browser whole-turn timeout.
A turn the host has ended carries one `RunFailureReason` as its stream error text: the page reads
`deadline_exceeded` as a timeout (D5) and the others as an unfinished reply (D18). Every other stream
failure reads as a dropped connection (D4). "Try again" acts on what the host has said of the question,
never on the notice: an ended one is sent under a new turn key, one with no operation yet under the
same key, and one an operation has taken is only read (`use-stream-recovery.ts`).

## Pitfalls

- `src/routeTree.gen.ts` is generated. Do not hand-edit it; oxlint and coverage ignore it. The unit
  pool runs without the TanStack Start vite plugin, so `tests/setup/generate-route-tree.ts`
  (vitest `globalSetup`) emits it before the suite; a normal build regenerates it otherwise.
- Coverage sweeps `src/**` (routes + `router.tsx` included, per campaign plan §0.6). Coverage is tiered by responsibility. Core transport and pure feature logic under `src/api/**`, `src/lib/**`, and `src/features/**/lib/**` use a 95% floor for statements, branches, functions, and lines. The complement of those core globs, which covers the remaining UI and route glue, uses an independent 85% floor for all four metrics. These floors are read from `vitest.config.ts` and ratchet upward within their tier when measured coverage supports it. `routeTree.gen.ts` and the Storybook fixtures (`src/**/*.stories.{ts,tsx}`) are the only exclusions besides the WebGL map glue listed in the config's exclude ledger.
- `OpenAPILink` captures `globalThis.fetch` at construction: build clients at call time (the lazy
  `catalog()` / `users()` singletons do), not at module top, or MSW patching is missed in tests.
- A normal build must run before preview or build-output integration checks inspect `.output/`.
- Root lint strictness applies here; do not copy the frozen `frontend/` ESLint setup.
