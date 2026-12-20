import { defineConfig } from "vitest/config";
import { animalIslandAliases } from "./animal-island-vite";

export default defineConfig({
  define: { __ANIMICHI_DEV_MOCK__: false },
  resolve: { alias: animalIslandAliases, dedupe: ["react", "react-dom"] },
  test: {
    // Let jsdom install origin-scoped storage instead of Node's host WebStorage globals.
    execArgv: ["--no-experimental-webstorage"],
    server: { deps: { inline: [/animal-island-ui-tailwind/u] } },
    css: true,
    include: ["tests/unit/**/*.test.ts", "tests/unit/**/*.test.tsx"],
    globalSetup: ["tests/setup/generate-route-tree.ts"],
    setupFiles: [
      "tests/setup/dom-cleanup.ts",
      "tests/setup/query-error-text.ts",
      "tests/setup/viewport-hermetic.ts",
      "tests/setup/runtime-config.ts",
      "tests/setup/auth-hermetic.ts",
      "tests/setup/neon-auth-sdk.ts",
      "tests/setup/turnstile-hermetic.ts",
      "tests/setup/msw-lifecycle.ts",
    ],
    environmentOptions: { jsdom: { url: "http://localhost:3000" } },
    coverage: {
      provider: "istanbul",
      reporter: ["text", "lcov"],
      include: ["src/**/*.{ts,tsx}"],
      // routeTree.gen.ts is generated (excluded per repo pitfall); routes and
      // router.tsx are now in the sweep per campaign plan §0.6 (owner-signed
      // 100%->90% analytics-real ratchet: the denominator now includes routes).
      exclude: [
        "src/routeTree.gen.ts",
        // Storybook fixtures exercise the component catalog and are covered by
        // the Storybook build, not this Istanbul unit-test denominator.
        "src/**/*.stories.{ts,tsx}",
        // WebGL map glue: instantiates maplibre-gl (requires a real GL context + dynamic imports),
        // unrunnable under jsdom. Its pure inputs (style/layers/pins/geometry) are unit-covered; the
        // live mount is covered by S0.4's browser ACs (Tester). Per campaign plan §0.6 exclude ledger.
        "src/features/map-spike/map-controller.ts",
        // The _dev map-spike route only wires the maplibre container mount (attachMapSpike ->
        // map-controller above). It cannot render under jsdom for the same GL reason; the mount is a
        // browser AC (S0.4). Same §0.6 exclude-ledger rationale as map-controller.ts (surfaced when
        // routes/** entered the sweep in C0.1).
        "src/routes/_dev/map-spike.tsx",
        // Bubble-map WebGL basemap glue: instantiates maplibre-gl (real GL context + dynamic
        // imports), unrunnable under jsdom. Its pure inputs (bubble-geometry) are unit-covered and
        // the interactive bubble overlay/sheet are DOM-covered; the live mount is an S5.2 browser AC
        // (Tester). Same §0.6 exclude-ledger rationale as map-controller.ts.
        "src/features/bubble-map/bubble-map-controller.ts",
        // BubbleMap entry only owns the ref + effect that mounts the basemap (attachBubbleMap ->
        // bubble-map-controller above); it cannot render under jsdom for the same GL reason. The
        // testable state/overlay/sheet live in BubbleMapPanel. Same §0.6 exclude-ledger rationale
        // as routes/_dev/map-spike.tsx.
        "src/features/bubble-map/BubbleMap.tsx",
        // Shared MapLibre adapter owns the browser-only WebGL lifecycle. Its state machine is
        // exercised by the browser canary and adapter unit tests with a deterministic module stub.
        "src/features/maplibre/maplibre-adapter.ts",
        // The canary route is a browser-only smoke surface for the adapter, not an SSR/jsdom page.
        "src/routes/_dev/map-canary.tsx",
      ],
      // Coverage is tiered by responsibility. Core transport and pure feature logic keep a
      // 95% floor, while UI and route glue keep an independent 85% floor through the complement
      // glob below. Each tier may ratchet upward on its own when the measured coverage supports it.
      thresholds: {
        statements: 85,
        branches: 85,
        functions: 85,
        lines: 85,
        "src/api/**/*.{ts,tsx}": {
          statements: 95,
          branches: 95,
          functions: 95,
          lines: 95,
        },
        "src/lib/**/*.{ts,tsx}": {
          statements: 95,
          branches: 95,
          functions: 95,
          lines: 95,
        },
        "src/features/**/lib/**/*.{ts,tsx}": {
          statements: 95,
          branches: 95,
          functions: 95,
          lines: 95,
        },
        "!(src/api/**/*.{ts,tsx}|src/lib/**/*.{ts,tsx}|src/features/**/lib/**/*.{ts,tsx})": {
          statements: 85,
          branches: 85,
          functions: 85,
          lines: 85,
        },
      },
    },
  },
});
