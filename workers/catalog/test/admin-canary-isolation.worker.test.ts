import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env } from "../src/index";
import { mountAdminRoutes, type AcquirePrisma } from "../src/import/admin-routes";
import * as snapshotModule from "../src/publish/snapshot";
import type { CatalogPrisma } from "../src/db/prisma";
import { inMemoryRunStore, type InMemoryRunStore } from "./fakes/in-memory-run-store";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { stubEgressSigningKey } from "./egress-stub";

/**
 * The canary's durable identity is not the day's (#1016 AC5).
 *
 * Both admin entries now sign their upstream calls, so a canary can genuinely
 * succeed — and a successful run is recorded. Recorded under the DAY'S key it
 * is poison: the full ingest or the cron that follows reads a completed row,
 * skips its entire inventory as already done, and the publish gate treats the
 * canary's few works as authorization for the day's snapshot.
 *
 * The regression sequence, driven through the real Hono routes, the default
 * runners, the real run protocol and the real publish gate — only the run row
 * (in-memory contract implementation), the per-work upstream ingest, the
 * calendar fetch and the publisher are fakes:
 *
 *   canary, then full ingest, same UTC day → the canary publishes nothing,
 *   the full ingest still processes the whole inventory, and publication
 *   happens exactly once — for the full ingest.
 */

const EPOCH = Date.parse("2026-08-14T10:00:00.000Z");
const STALE_MS = 6 * 60 * 60 * 1000;

const shared = vi.hoisted(() => ({ ingested: [] as string[], keys: [] as unknown[] }));
const shared_holder = vi.hoisted(() => ({ current: { store: null as InMemoryRunStore | null } }));

vi.mock("../src/ingest/run-store", () => {
  return {
    readRunRow: (_q: unknown, id: string) => store().ports.readRun(id),
    beginRunRow: (_q: unknown, id: string) => store().ports.beginRun(id),
    recordRunRow: (_q: unknown, id: string, snapshot: never, lease: never) => store().ports.recordRun(id, snapshot, lease),
    markRunFailedRow: (_q: unknown, id: string, failures: never) => store().ports.markRunFailed(id, failures),
  };
});

vi.mock("../src/ingest/run-ingest", () => ({
  ingestRunWork: (
    _q: unknown,
    bangumiId: string,
    _runId: string,
    budget: { spend: (row: { work: number; requests: number }) => void },
    upstream: unknown,
  ) => {
    shared.ingested.push(bangumiId);
    shared.keys.push((upstream as { egressSigningKey?: unknown }).egressSigningKey);
    budget.spend({ work: 1, requests: 2 });
    return Promise.resolve({ outcome: "ingested" as const });
  },
}));

vi.mock("../src/ingest/raw-history", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/ingest/raw-history")>();
  return { ...original, cleanupRawHistory: () => Promise.resolve(0) };
});

vi.mock("../src/ingest/season", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/ingest/season")>();
  return { ...original, fetchCurrentSeason: () => Promise.resolve([]) };
});

vi.mock("../src/publish/snapshot", async (importOriginal) => {
  const original = await importOriginal<typeof snapshotModule>();
  return { ...original, publishSnapshot: vi.fn(() => Promise.resolve({ status: "published", snapshotId: "snap-1" })) };
});

function store(): InMemoryRunStore {
  const current = shared_holder.current.store;
  if (current === null) throw new Error("the test store was not reset for this case");
  return current;
}

const CONN_STR = "postgresql://user:pw@catalog.example/animichi";
const inventory = Array.from({ length: 35 }, (_, index) => `work-${String(index + 1)}`);

/** The route seam: positional answers — the inventory SELECT answers the catalog's 35 works. */
function routePrisma(): CatalogPrisma {
  return fakeCatalogPrisma(inventory.map((id) => ({ id })));
}

function mounted(objectStore: ReturnType<typeof inMemoryObjectStore>["store"]): Hono<{ Bindings: Env }> {
  const acquirePrisma: AcquirePrisma = () => Promise.resolve({ query: routePrisma(), dispose: () => Promise.resolve() });
  const app = new Hono<{ Bindings: Env }>();
  mountAdminRoutes(app, {
    // No `deps`: the production default runners are the subject of this test.
    resolveDb: () => Promise.resolve({ connStr: CONN_STR }),
    resolveStore: () => objectStore,
    acquirePrisma,
    nowClock: () => EPOCH,
  });
  return app;
}

const ROUTE_KEY = { current: "" };

function envWithKey(): Env {
  return { ENVIRONMENT: "staging", CATALOG_ADMIN_TOKEN: "ops-token", INGEST_SIGNING_KEY: ROUTE_KEY.current };
}

function post(app: Hono<{ Bindings: Env }>, path: string): Promise<Response> | Response {
  return app.request(path, { method: "POST", headers: { authorization: "Bearer ops-token" } }, envWithKey());
}

describe("canary then full ingest on the same UTC day", () => {
  beforeEach(() => {
    shared_holder.current.store = inMemoryRunStore(EPOCH, STALE_MS);
    shared.ingested.length = 0;
    shared.keys.length = 0;
    ROUTE_KEY.current = stubEgressSigningKey();
    vi.mocked(snapshotModule.publishSnapshot).mockClear();
  });

  it("the canary neither publishes nor suppresses the day's full run", async () => {
    const objects = inMemoryObjectStore();
    const app = mounted(objects.store);

    const canary = await post(app, "/catalog/admin/canary");
    expect(canary.status).toBe(200);
    const canaryBody = await canary.json<{ status: string; runId: string }>();
    expect(canaryBody.status).toBe("complete");
    expect(canaryBody.runId).toBe("canary-2026-08-14");
    // The day's row does not exist after a canary: nothing may speak for it.
    expect(store().row("daily-2026-08-14")).toBeNull();
    expect(store().row("canary-2026-08-14")?.status).toBe("complete");

    // The canary is ingest-only: nothing was staged, published or collected.
    expect(vi.mocked(snapshotModule.publishSnapshot)).not.toHaveBeenCalled();
    expect(objects.keys()).toEqual([]);
    const afterCanary = shared.ingested.length;

    const full = await post(app, "/catalog/admin/full-ingest");
    expect(full.status).toBe(200);
    const fullBody = await full.json<{ status: string; runId: string }>();
    expect(fullBody.status).toBe("complete");
    expect(fullBody.runId).toBe("daily-2026-08-14");

    // The full ingest ran the whole inventory — the canary's completed row
    // never spoke for the day — and publication happened exactly once, for it.
    expect(new Set(shared.ingested.slice(afterCanary)).size).toBe(35);
    expect(vi.mocked(snapshotModule.publishSnapshot)).toHaveBeenCalledTimes(1);
    // Every upstream call both commands made carried the key the ROUTE
    // resolved: the default runners thread it end to end. Deleting the
    // seams.upstream forwarding in createAdminDeps turns this assertion red.
    expect(shared.keys.length).toBeGreaterThan(0);
    expect(new Set(shared.keys)).toEqual(new Set([ROUTE_KEY.current]));
  });

  it("a full ingest that already completed the day is an idempotent no-op for the canary's sibling", async () => {
    const objects = inMemoryObjectStore();
    const app = mounted(objects.store);

    const first = await post(app, "/catalog/admin/full-ingest");
    expect(first.status).toBe(200);
    const afterFirst = shared.ingested.length;

    const second = await post(app, "/catalog/admin/full-ingest");
    expect(second.status).toBe(200);

    // The day's row is complete: the second full ingest ingests nothing and
    // the run is replayed, so publication still happens — for the same run id.
    expect(shared.ingested.length).toBe(afterFirst);
    expect(vi.mocked(snapshotModule.publishSnapshot)).toHaveBeenCalledTimes(2);
    const [, secondRunId] = vi.mocked(snapshotModule.publishSnapshot).mock.calls[1] ?? [];
    expect((secondRunId as { sourceRunId?: string } | undefined)?.sourceRunId).toBe("daily-2026-08-14");
  });
});
