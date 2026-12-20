# V4 dependency and UI SDK spike

Date: 2026-12-20
Branch: `spike/v4-deps-test`
Baseline: `0ec0f454f2be664cc3533baa83f7fa99574eceed`
Clean documentation branch: `docs/v4-frontend-adrs-and-spec`
Decisions this spike fed: [ADR-0012](../adr/0012-v4-washi-design-system-and-ui-foundation.md), [ADR-0013](../adr/0013-hybrid-generative-ui-and-agent-bridge.md), [ADR-0014](../adr/0014-clean-slate-cutover-v2-contracts-and-4gate-pipeline.md)

> Language note: this report uses ADR-0002 published language throughout — `Point`, `Bangumi`, `Itinerary`, `SavedRoute`, `Session`. Where the spike commit itself referenced legacy identifiers (e.g. the `Spot`-prefixed canvas in the old delete list), this record writes the v4 name; the legacy names appear only when quoting a path that literally exists in the tree today.

## Scope and method

The spike branch was created from the baseline and used the workspace resolver with `strictDepBuilds: true`, `minimumReleaseAge: 1440`, and `catalogMode: strict`. The comparison packages were installed in `apps/web`, then a temporary Storybook specimen was typechecked, linted, bundled, and removed before the documentation branch was created. No request was made to Anitabi upstream.

The registry reported no requested latest release younger than 24 hours at the run time. The newest requested releases were `maplibre-gl@6.23.0` at `2026-12-18T22:12:19.538Z`, `@tanstack/react-query@5.108.9` at `2026-12-18T18:47:23.942Z`, `ai@7.1.15` at `2026-12-18T17:42:26.609Z`, and `@ai-sdk/react@4.0.211` at `2026-12-18T17:39:32.427Z`. All were older than 24 hours when resolved.

## Resolved versions

The `before` column records the installed lockfile version at baseline. The `after` column records the version resolved by the spike lockfile.

| Family | Before | After | Result |
|---|---:|---:|---|
| `typescript` | `7.0.2` | `7.1.2` | Resolved under the catalog and TS 7 typecheck passed |
| `@tanstack/react-query` | `5.108.2` | `5.108.9` | Moved with the router family |
| `@tanstack/react-router` | `1.170.46` | `1.171.0` | Moved with the router family |
| `@tanstack/react-router-ssr-query` | `1.167.3` | `1.167.3` | Already current |
| `@tanstack/react-start` | `1.169.5` | `1.170.1` | Moved with the router family |
| `@tanstack/router-generator` | `1.168.0` | `1.169.1` | Moved with the router family |
| `@tanstack/router-core` | multiple baseline candidates | `1.172.0` only | Lockfile grep found one resolved core |
| `tailwindcss` | `4.3.5` | `4.3.5` | Already latest 4.x |
| `@tailwindcss/vite` | `4.3.5` | `4.3.5` | Already latest 4.x |
| `storybook` | `10.6.7` | `11.0.7` | Build passed after the Storybook 11 toolbar type adjustment |
| `@storybook/react-vite` | `10.6.7` | `11.0.7` | Build passed |
| `@storybook/addon-a11y` | absent | `11.0.7` | Installed for the workshop baseline |
| `ai` | `7.0.105` | `7.1.15` | Resolved and web build passed |
| `@ai-sdk/react` | `4.0.108` | `4.0.211` | Resolved and web build passed |
| `maplibre-gl` | `6.19.0` | `6.23.0` | Resolved and web build passed |
| `pmtiles` | `4.5.0` | `4.5.0` | Already latest |
| `@protomaps/basemaps` | `5.7.2` | `5.7.2` | Already latest |
| `@ui-sdk/core` | absent | `0.1.0-beta.26` | Installed for the Agent Bridge spike |
| `@ui-sdk/react` | absent | `0.1.0-beta.26` | Installed for React behavior primitives |
| `@base-ui/react` | absent | `1.10.0` | Installed for the primitive comparison |
| `@json-render/core` | absent | `0.24.0` | Required by the typed React catalog |
| `@json-render/react` | absent | `0.24.0` | Installed for the micro-block catalog |
| `@modelcontextprotocol/ext-apps` | absent | `2.2.0` | Installed for host integration types |
| `clsx` | transitive only | `2.1.1` | Added as a direct `cn()` dependency candidate |
| `tailwind-merge` | transitive only | `3.7.3` | Added as a direct `cn()` dependency candidate |

The `infra/database-access` TypeScript `^5.0.0` constraint and the Pulumi `<7` support hold-back were left untouched. Pi packages remained on the owner-approved `0.87.1` line. The two existing Vitest-related hold-backs were not changed.

## Contract checks

| Check | Result | Evidence |
|---|---|---|
| `pnpm install` policy checks | Pass | pnpm reported `Lockfile passes supply-chain policies` |
| `ruby test/repo-config/dependency-hold-backs.test.rb` | Blocked in spike env | `/bin/bash: ruby: command not found`, exit `127` on the Linux spike machine; these checks run on macOS (the owner's machine) and in CI, where Ruby is present — the final verification of the versions above belongs there |
| `ruby test/repo-config/pnpm-lock-one-version.test.rb` | Blocked in spike env | same as above |
| Manual router-core inspection | Pass by inspection | `grep` found only `@tanstack/router-core@1.172.0` in the spike lockfile |

The Ruby contract status is an environment limitation of the spike machine. It is not reported as a passing test.

## Required web gates

| Command | Result | Measured output |
|---|---|---|
| `pnpm --filter web run typecheck` | Pass | route generation completed and `tsc --noEmit` exited `0` |
| `pnpm --filter web run lint:oxlint` | Pass | route generation completed and type-aware oxlint exited `0` |
| `pnpm --filter web run build` | Pass | `vite v8.3.8`, `951 modules transformed`, Nitro server built, total `2.42 MB` (`689 kB gzip`) |
| `pnpm --filter web run build-storybook` | Pass | `Building storybook v11.0.7`, `1164 modules transformed`, build completed successfully |

The web build emitted existing warnings for extensionless Vite imports and a MapLibre chunk larger than 500 kB. Storybook emitted the extensionless Storybook import warning and the large MapLibre/iframe chunk warning. Neither warning failed its gate.

Storybook 11 initially exposed two existing type incompatibilities in `.storybook/preview.tsx` because `ToolbarArgType` no longer accepts `defaultValue`. Removing those two invalid properties made the latest Storybook typecheck and build pass. This is a migration change for the FE-T0 implementation ticket.

## Specimen findings

The temporary specimen exercised the following installed APIs.

- `@ui-sdk/react/toggle` provided an unstyled behavior primitive with state-driven Tailwind classes.
- `createAgent()` from `@ui-sdk/react/agent` exposed `snapshot()`, `query()`, and `act()`. The specimen wired an input `onValueChange` callback and guarded `details.source === "agent"` before recording agent-originated changes — the guardrail that blocks agent-origin save/delete/retainExif mutations in the v4 workbench (ADR-0013).
- Base UI `Dialog.Root`, `Dialog.Trigger`, `Dialog.Portal`, `Dialog.Backdrop`, `Dialog.Popup`, `Dialog.Title`, `Dialog.Description`, and `Dialog.Close` provided the accessible dialog comparison. Its parts composed cleanly with Tailwind v4 utility classes.
- `@json-render/core` `defineCatalog`, `@json-render/react` `defineRegistry`, `Renderer`, and `createRenderer` produced a typed `WeatherRouteCompare` catalog entry. The catalog was validated by Zod and rendered through the registry.
- `@modelcontextprotocol/ext-apps` supplied `McpUiHostContext` types for a host-agnostic route widget. The widget accepted pure props and an `onSwap` callback, so a host can provide state and events without requiring an MCP runtime in the component.

The build proves module resolution, TypeScript compatibility, lint compatibility, and bundle inclusion. It does not prove browser interaction, axe results, SSR hydration behavior for the beta SDK, or an actual MCP host handshake. Those belong to the dedicated 4-Gate pipeline described in ADR-0014.

## Engineering verdict

Use `@ui-sdk/core` plus `@ui-sdk/react` for behavior primitives and the Agent Bridge. The bridge's `snapshot/query/act` surface gives the Fox agent, the exploratory QA Agent Track B, and a future WebMCP adapter a structured control plane. The `details.source` guard makes agent-originated state changes observable and cancellable in application callbacks.

Use Base UI or the existing shadcn Base UI foundation for general application primitives. Keep heavy stateful surfaces as application-owned components with pure props. Use `@json-render/react` only for validated conversational micro-blocks. Keep MCP Apps at a pure-props boundary until a host-specific integration is required.

The beta caveat is real. `0.1.0-beta.26` passed the TypeScript 7, type-aware oxlint, Vite, and Storybook build gates in this repository. The spike did not validate every SSR path or browser-level focus and accessibility behavior. The first production use therefore needs a focused Storybook interaction suite and staging Agent Bridge checks before it becomes a dependency of the core route flow.

## FE-T0 clean-slate inventory

This inventory is a planning boundary for the clean-slate PR. It does not delete anything in the spike commit.

### Keep list

- `apps/web/src/router.tsx`, `apps/web/src/start.ts`, `apps/web/src/client.tsx`, and generated `apps/web/src/routeTree.gen.ts`
- `apps/web/src/api/**`, `apps/web/src/platform/**`, `apps/web/src/lib/auth/**`, `apps/web/src/lib/runtime-config/**`, and `apps/web/src/i18n/**`
- `apps/web/src/routes/__root.tsx` plus route files retained by the v4 route map
- `apps/web/src/styles/globals.css`, `apps/web/src/styles/fonts.css`, and the font assets referenced by the retained design system
- `apps/web/vite.config.ts`, `apps/web/wrangler.jsonc`, `apps/web/tsconfig.json`, `apps/web/package.json`, and the package-manager lock/config files after migration
- `apps/web/.storybook/main.ts`, `.storybook/preview.tsx`, and the new CSF3 stories after the Storybook 11 migration
- `e2e/playwright.config.ts`, `e2e/fixtures/**`, `e2e/helpers/**`, `e2e/agent-discovered/**`, and `e2e/visual/**`

### Delete list

- `apps/web/src/features/chat/registry.ts` and the legacy four-card registry path
- `apps/web/src/features/chat/**` components that only implement the old chat card DOM, while retaining transport, contract mapping, and reusable logic identified by the FE-T0 review
- `apps/web/src/features/map-spike/**` and `apps/web/src/features/bubble-map/**` after the shared `PointMapCanvas` replacement is landed
- `apps/web/src/components/home/**`, `apps/web/src/components/settings/**`, and old page-only components replaced by the v4 stage, settings dialog, and directory surfaces
- `apps/web/src/styles/chat.css`, `apps/web/src/styles/shiori.css`, `apps/web/src/styles/shiori-photos.css`, `apps/web/src/styles/shiori-generator.css`, `apps/web/src/styles/settings.css`, and page stylesheets after token migration
- `apps/web/src/features/anime/**`, `apps/web/src/features/my-routes/**`, `apps/web/src/features/route-detail/**`, and `apps/web/src/features/splash/**` when their old DOM is replaced by the v4 slices (`features/bangumi-directory/`, `features/account/`, `/routes` SavedRoute library)
- Old DOM-specific `e2e/web-*.spec.ts` files that assert retired markup, together with their obsolete fixtures
- The `animal-island-ui-tailwind` dependency and aliases after retained behavior is replaced by the v4 primitive layer

Every delete is gated by a replacement acceptance criterion in the ticket DAG (`docs/specs/2026-12-20-v4-codebase-design-and-tickets.md`). The keep list preserves API, platform, route boot, auth, and test infrastructure boundaries.
