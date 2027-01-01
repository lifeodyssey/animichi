import { Hono } from "hono";
import { vi } from "vitest";
import type { Env } from "../src/index";
import { mountAdminRoutes, type AdminRouteOptions } from "../src/import/admin-routes";
import { productionLaunchDependencies, type runManualLaunchAttempt } from "../src/scheduled/launch-catalog";
import type { emitFirstFillSettlement } from "../src/settlement/emit";
import { stubEgressSigningKey } from "./egress-stub";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

export const path = "/catalog/admin/launch-slot";
export const payload = {
  schemaVersion: 1, utcDay: "2026-12-28", slot: "a", expectedAttempt: 1,
  reason: "private recovery note", requestedBy: "ops[bot]", requestedAt: "2026-12-28T08:17:00Z",
  idempotencyKey: "launch-2026-12-28-a", workflowRunId: "run/123#1",
};
export const epoch = Date.parse(payload.requestedAt);
export const headers = { authorization: "Bearer operator", "content-type": "application/json; charset=utf-8" };
export const env: Env = { ENVIRONMENT: "production", CATALOG_ADMIN_TOKEN: "operator", INGEST_SIGNING_KEY: stubEgressSigningKey() };
export const executed = { claimed: true, attempted: 7, ingested: 7, failed: 0, skipped: 0 };

export function fixture(overrides: AdminRouteOptions = {}) {
  const app = new Hono<{ Bindings: Env }>();
  const query = unreachableCatalogPrisma();
  const { store } = inMemoryObjectStore();
  const lines: string[] = [];
  const dispose = vi.fn(() => Promise.resolve());
  const resolveDb = vi.fn(() => Promise.resolve({ connStr: "postgresql://db.example/catalog" }));
  const acquirePrisma = vi.fn(() => Promise.resolve({ query, dispose }));
  const run = vi.fn<typeof runManualLaunchAttempt>().mockResolvedValue(executed);
  const settle = vi.fn<typeof emitFirstFillSettlement>();
  const telemetry = { environment: "production" as const, sink: (line: string) => { lines.push(line); } };
  const launchDeps = { ...productionLaunchDependencies(), telemetry, nowMs: () => epoch };
  mountAdminRoutes(app, { releaseMode: "launch-first-fill", resolveDb, resolveStore: () => store, acquirePrisma, runManual: run, settle, launchDeps, ...overrides });
  const post = (body: unknown = payload, bindings = env) =>
    app.request(path, { method: "POST", headers, body: JSON.stringify(body) }, bindings);
  return { app, post, run, settle, query, store, dispose, resolveDb, acquirePrisma, telemetry, lines };
}
