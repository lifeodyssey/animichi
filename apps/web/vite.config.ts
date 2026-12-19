import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { nitroV2Plugin } from "@tanstack/nitro-v2-vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { animalIslandAliases } from "./animal-island-vite";
import { catalogMockResponse } from "./src/mocks/dev-catalog";

const require = createRequire(import.meta.url);
const MSW_WORKER_PATH = join(dirname(require.resolve("msw")), "..", "mockServiceWorker.js");

function serveMockRoute(pathname: string, res: ServerResponse): boolean {
  if (pathname === "/mockServiceWorker.js") {
    res.statusCode = 200;
    res.setHeader("content-type", "text/javascript; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end(readFileSync(MSW_WORKER_PATH));
    return true;
  }
  const mock = catalogMockResponse(pathname);
  if (mock === undefined) return false;
  res.statusCode = mock.status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(mock.body);
  return true;
}

/** Dev-only middleware: worker + SSR catalog data; never part of build output. */
function devMockPlugin(enabled: boolean): Plugin {
  return {
    name: "animichi-dev-mock",
    apply: "serve",
    configureServer(server) {
      if (!enabled) return;
      server.middlewares.use((req, res, next) => {
        const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
        if (serveMockRoute(pathname, res)) return;
        next();
      });
    },
  };
}

export default defineConfig(({ command }) => {
  const mockMode = command === "serve" && process.env.VITE_MSW === "true";
  return {
    define: { __ANIMICHI_DEV_MOCK__: mockMode },
    resolve: { alias: animalIslandAliases, dedupe: ["react", "react-dom"] },
    plugins: [
      tailwindcss(),
      tanstackStart({
        // Block browser-only SDKs from entering the server module graph:
        // - `@neondatabase/auth` mints a BroadcastChannel tab id with `crypto.randomUUID()`
        //   at module scope, which workerd rejects outside an I/O context (500 on every request).
        // - `maplibre-gl` and `pmtiles` are browser-only WebGL/tile packages (~1.1 MB raw) that
        //   bloat the Cloudflare Worker bundle if reachable during SSR.
        // Main CD promotes Nitro's prebuilt chunks with `--no-bundle`, so any accidental import
        // ships verbatim; failing the build names the offending import chain immediately.
        importProtection: {
          behavior: "error",
          server: {
            specifiers: [
              "@neondatabase/auth",
              /^@neondatabase\/auth\//u,
              "maplibre-gl",
              /^maplibre-gl\//u,
              "pmtiles",
              /^pmtiles\//u,
            ],
          },
        },
      }),
      // compatibilityDate >= 2024-09-19 selects nitropack's modern assets-binding cloudflare-module preset (not legacy Workers Sites).
      // plugins paths resolve against srcDir (= this directory); nitroV2Plugin spreads this config into createNitro.
      nitroV2Plugin({
        preset: "cloudflare-module",
        compatibilityDate: "2025-07-15",
        plugins: ["./src/server/noindex-plugin.ts", "./src/server/runtime-config-plugin.ts"],
      }),
      viteReact(),
      devMockPlugin(mockMode),
    ],
  };
});
