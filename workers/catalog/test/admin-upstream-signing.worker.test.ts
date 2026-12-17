import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env } from "../src/index";
import { mountAdminRoutes, type AcquirePrisma, type AdminDeps, type AdminRouteOptions } from "../src/import/admin-routes";
import { fullIngest, runCanaryCommand } from "../src/import/admin-commands";
import * as dailyRunModule from "../src/ingest/catalog-daily-run";
import type { CatalogPrisma } from "../src/db/prisma";
import { fakeCatalogPrisma, unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { stubEgressSigningKey } from "./egress-stub";

/**
 * The admin commands' egress signing key (#1792 fail-closed, exercised by hand).
 *
 * Production's cron resolves INGEST_SIGNING_KEY into every upstream call a pass
 * makes; the manual admin entries run the SAME pipeline, so they must hand it
 * the same signing access. An admin run without the key is not "best effort":
 * it can only fail — every anitabi fetch refuses unsigned — while burning works
 * into the run ledger. The route therefore fails CLOSED on a missing or
 * malformed key, before the pipeline is touched, and a configured key reaches
 * the pipeline's upstream access on both commands.
 */

vi.mock("../src/ingest/catalog-daily-run", async (importOriginal) => {
  const original = await importOriginal<typeof dailyRunModule>();
  return { ...original, catalogDailyRun: vi.fn(original.catalogDailyRun) };
});

beforeEach(() => {
  vi.mocked(dailyRunModule.catalogDailyRun).mockClear();
});

const query: CatalogPrisma = unreachableCatalogPrisma();
const CONN_STR = "postgresql://user:pw@catalog.example/animichi";
const acquirePrisma: AcquirePrisma = () => Promise.resolve({ query, dispose: () => Promise.resolve() });

function options(overrides: Partial<AdminRouteOptions> = {}): AdminRouteOptions {
  return { resolveDb: () => Promise.resolve({ connStr: CONN_STR }), acquirePrisma, ...overrides };
}

async function post(path: string, env: Env): Promise<Response> {
  const testApp = new Hono<{ Bindings: Env }>();
  mountAdminRoutes(testApp, options());
  return await testApp.request(path, { method: "POST", headers: { authorization: "Bearer ops-token" } }, env);
}

function envWith(key: string | undefined): Env {
  return { ENVIRONMENT: "staging", CATALOG_ADMIN_TOKEN: "ops-token", INGEST_SIGNING_KEY: key };
}

describe("the admin entries fail closed without the egress signing key", () => {
  it("answers 503 before touching the pipeline when the key is absent", async () => {
    const deps: AdminDeps = { runFull: vi.fn(), runCanary: vi.fn() };
    const testApp = new Hono<{ Bindings: Env }>();
    mountAdminRoutes(testApp, options({ deps }));

    const res = await testApp.request("/catalog/admin/full-ingest", {
      method: "POST",
      headers: { authorization: "Bearer ops-token" },
    }, envWith(undefined));

    expect(res.status).toBe(503);
    expect(deps.runFull).not.toHaveBeenCalled();
  });

  it("answers 503 for a key the documented generator cannot produce", async () => {
    const res = await post("/catalog/admin/canary", envWith("not-a-key"));

    expect(res.status).toBe(503);
  });
});

describe("the admin pipelines hand the signing key to the run's upstream access", () => {
  it("fullIngest signs the daily run with the key the route resolved", async () => {
    const key = stubEgressSigningKey();
    const run = vi.mocked(dailyRunModule.catalogDailyRun);
    run.mockResolvedValue({ status: "complete", runId: "daily-1", createdAt: "t" });
    // The inventory read is a real plan over the real builder; an empty answer
    // is an empty catalog, which is all this seam needs to reach the run call.
    // The calendar resolver is an explicit stub: the default fetches the
    // Bangumi season, and this pool refuses any unstubbed upstream request.
    const inventoryQuery = fakeCatalogPrisma([]);

    await fullIngest(inventoryQuery, 1_700_000_000_000, null, () => Promise.resolve([]), { egressSigningKey: key });

    const [, , , , upstream] = run.mock.calls[0] ?? [];
    expect(upstream?.egressSigningKey).toBe(key);
  });

  it("runCanaryCommand signs its run the same way", async () => {
    const key = stubEgressSigningKey();
    const run = vi.mocked(dailyRunModule.catalogDailyRun);
    run.mockResolvedValue({ status: "complete", runId: "daily-1", createdAt: "t" });

    await runCanaryCommand(query, 1_700_000_000_000, { egressSigningKey: key });

    const [, , , , upstream] = run.mock.calls[0] ?? [];
    expect(upstream?.egressSigningKey).toBe(key);
  });

  it("the route threads the resolved key into the runner's seams", async () => {
    const key = stubEgressSigningKey();
    const runFull = vi.fn<AdminDeps["runFull"]>().mockResolvedValue({ status: "complete", runId: "r", createdAt: "t" });
    const deps: AdminDeps = { runFull, runCanary: vi.fn() };
    const testApp = new Hono<{ Bindings: Env }>();
    mountAdminRoutes(testApp, options({ deps }));

    const res = await testApp.request("/catalog/admin/full-ingest", {
      method: "POST",
      headers: { authorization: "Bearer ops-token" },
    }, envWith(key));

    expect(res.status).toBe(200);
    const [seams] = runFull.mock.calls[0] ?? [];
    expect(seams?.upstream.egressSigningKey).toBe(key);
  });
});
