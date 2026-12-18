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
import { findAnimeOverview, mockPopular } from "./src/mocks/data";

const require = createRequire(import.meta.url);
const MSW_WORKER_PATH = join(dirname(require.resolve("msw")), "..", "mockServiceWorker.js");

interface MockResponse {
  readonly status: number;
  readonly body: string;
}

function catalogMockResponse(pathname: string): MockResponse | undefined {
  const overviewPrefix = "/catalog/public/anime-overview/";
  if (pathname === "/catalog/public/popular") {
    return { status: 200, body: JSON.stringify({ bangumi: mockPopular }) };
  }
  if (!pathname.startsWith(overviewPrefix)) return undefined;
  const bangumiId = decodeURIComponent(pathname.slice(overviewPrefix.length));
  const overview = findAnimeOverview(bangumiId);
  return overview === undefined
    ? { status: 404, body: JSON.stringify({ defined: true, code: "NOT_FOUND", status: 404, message: "anime overview not found" }) }
    : { status: 200, body: JSON.stringify(overview) };
}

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
        // `@neondatabase/auth` mints a BroadcastChannel tab id with `crypto.randomUUID()`
        // at module scope. workerd evaluates every module top level outside an I/O context,
        // so the SDK merely reaching the server graph makes the Worker answer 500 to every
        // request, static assets included. Wrangler's esbuild pass used to hide that by inlining dynamic imports
        // into lazy initialisers; main CD promotes Nitro's prebuilt chunks with `--no-bundle`,
        // which does not. Auth is a browser concern here, so the build fails rather than
        // ships a dead Worker — and the violation names the import chain that reintroduced it.
        importProtection: {
          behavior: "error",
          server: { specifiers: ["@neondatabase/auth", /^@neondatabase\/auth\//u] },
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
