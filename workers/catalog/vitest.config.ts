import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

/**
 * Worker test config (vitest 4 + @cloudflare/vitest-pool-workers). The pool is
 * applied as a plugin via `cloudflareTest(...)` (the `defineWorkersConfig` /
 * `poolOptions.workers` API was removed in the v3→v4 migration).
 *
 * Covers tests that import the Hono app and exercise it inside the workerd
 * runtime (*.worker.test.ts).
 *
 * Two Node configs sit beside this one, for the two reasons a suite cannot run
 * in workerd. `vitest.integration.config.ts` is the Docker PostGIS suite: a real
 * TCP socket + the `pg` driver, run as the `test:integration` script so no push
 * boots a container for free. `vitest.node.config.ts` is everything else Node —
 * `node:fs`, a child process, a Miniflare bucket — and it needs no container, so
 * `npm test` chains it after `test:worker` (#1771).
 */
/** Resolved from `import.meta.url` as a string and `node:path`: this config is
 * type-checked with Cloudflare's DOM-shaped globals, where a `URL` object is not
 * `node:url`'s (the note in `@animichi/test-postgres`'s `prisma-chain.ts`). */
const PG_POOL_STUB = join(dirname(fileURLToPath(import.meta.url)), "test/fakes/pg-pool-stub.ts");

/**
 * Where every outbound fetch a worker test did not stub ends up, instead of the
 * network: root `AGENTS.md` forbids a test to request a third-party upstream,
 * and on 2026-11-14 a worker test called the global `fetch` before it stubbed
 * it (one GET to api.bgm.tv, up to three to the deployed egress service).
 * Miniflare's `outboundService` receives the Worker's global `fetch()`; given a
 * function, it calls it here in Node with the request's original method and
 * URL. This sends nothing: it logs the request and throws, and Miniflare
 * answers the Worker's fetch with a 500 whose body is the error. A raw
 * `connect()` socket is not covered — Miniflare passes it through — and nothing
 * in this pool opens one (`pg` is the stub below).
 */
function refuseOutboundRequest(method: string, url: string): never {
  const refusal = `worker test pool refused an outbound request: ${method} ${url} (stub fetch in the test)`;
  console.error(refusal);
  throw new Error(refusal);
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: { outboundService: (request) => refuseOutboundRequest(request.method, request.url) },
    }),
  ],
  // `pg` is CommonJS and the pool runs workerd with the CJS→ESM shim disabled,
  // so `@prisma/orm-postgres/serverless` (which imports `pg.Client`) cannot load
  // here. The pool never opens a TCP connection; `test/fakes/pg-pool-stub.ts` is
  // the module that LOADS without one, and it fails loudly if a test reaches
  // for a real driver. The Node integration arm resolves the real `pg`.
  resolve: { alias: { pg: PG_POOL_STUB, "pg-cursor": PG_POOL_STUB } },
  test: {
    include: ["test/**/*.worker.test.ts"],
    // The worker pool shares one machine; module imports are slow enough that
    // vitest's 5s default budget blew out (scheduling, not test runtime).
    testTimeout: 20_000,
    coverage: {
      // The workerd pool runs JS instrumented in-runtime, so V8 coverage is not
      // available — istanbul is the supported provider for vitest-pool-workers.
      provider: "istanbul",
      include: ["src/**/*.ts"],
      reporter: ["text", "lcov"],
      // Expanded on 2026-11-20 (owner decision) to instrument all of `src/**/*.ts`
      // after removing the 6-directory exclude list; global thresholds were
      // re-baselined to the full-source measured floor (91.52/89.55/90.34/85.24)
      // while the original scope keeps its own glob floor (98.73/99.04/97.95/92.69,
      // above the prior 94/95/92/78 floor). UP only — never lower these to make a
      // change fit.
      thresholds: {
        lines: 91,
        functions: 89,
        statements: 90,
        branches: 85,
        "src/{*.ts,{adapters,application,db,domain}/**/*.ts}": {
          lines: 98,
          functions: 99,
          statements: 97,
          branches: 92,
        },
      },
    },
  },
});
