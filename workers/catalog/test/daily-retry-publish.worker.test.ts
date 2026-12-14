/**
 * Same-day retry of a completed daily run republishes nothing: the completed
 * run's persisted start time is the publish task key, so the second call
 * replays the first snapshot and leaves current/previous untouched.
 */
import { describe, expect, it } from "vitest";
import { catalogClient, type CatalogPrisma } from "../src/db/prisma";
import { catalogDailyRun } from "../src/ingest/catalog-daily-run";
import { dailyPolicy } from "../src/operational-config";
import { publishAfterRun } from "../src/publish/daily-snapshot";
import { readPointer } from "../src/publish/pointer";
import type { ObjectStore } from "../src/publish/object-store";
import { publishSnapshot, type PublishResult } from "../src/publish/snapshot";
import { gcSnapshots } from "../src/publish/snapshot-gc";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { planParams } from "./fakes/plan-inspection";

const FIRST_CALL_MS = Date.UTC(2026, 7, 14, 9, 0);
const RETRY_CALL_MS = Date.UTC(2026, 7, 14, 9, 5);
const COMPLETED_AT = "2026-08-14T09:00:00.000Z";
const EMPTY_INPUTS = { discovery: [], knownIds: new Set<string>(), tiered: [] };

function published(result: PublishResult | undefined): Extract<PublishResult, { status: "published" }> {
  expect(result?.status).toBe("published");
  return result as Extract<PublishResult, { status: "published" }>;
}

function retryPorts(
  store: ObjectStore, publishQuery: CatalogPrisma, runQuery: CatalogPrisma,
  results: PublishResult[], clock: { callMs: number },
) {
  return {
    runDailyIngest: () => catalogDailyRun(runQuery, clock.callMs, EMPTY_INPUTS, dailyPolicy()),
    publishRun: async (target: ObjectStore, runId: string, createdAt: string) => {
      const result = await publishSnapshot(
        { query: publishQuery, store: target },
        { sourceRunId: runId, createdAt },
      );
      results.push(result);
      return result;
    },
    gcSnapshots: (target: ObjectStore) => gcSnapshots(target, 2),
  };
}

describe("daily completed-run retry publish", () => {
  it("replays the completed run's snapshot at 09:05 and keeps the previous rollback target", async () => {
    const { store } = inMemoryObjectStore();
    const publishQuery = fakeTableRows({ bangumi: [{ id: "w1" }] });
    await publishSnapshot(
      { query: publishQuery, store },
      { sourceRunId: "daily-2026-08-13", createdAt: "2026-08-13T00:00:00.000Z" },
    );
    const seedId = (await readPointer(store)).current;
    expect(seedId).toEqual(expect.any(String));
    const runQuery = fakeTableRows({
      catalog_runs: [{ status: "complete", started_at: COMPLETED_AT, published_versions: {}, failures: [] }],
    });
    const results: PublishResult[] = [];
    const clock = { callMs: FIRST_CALL_MS };
    const ports = retryPorts(store, publishQuery, runQuery, results, clock);

    await publishAfterRun(store, ports);
    const afterFirst = await readPointer(store);
    expect(afterFirst.current).not.toBe(seedId);
    expect(afterFirst.previous).toBe(seedId);
    clock.callMs = RETRY_CALL_MS;
    await publishAfterRun(store, ports);

    expect(results).toHaveLength(2);
    expect(results.map((result) => published(result).replayed)).toEqual([false, true]);
    expect(results.map((result) => {
      const { sourceRunId, createdAt } = published(result).snapshot;
      return [sourceRunId, createdAt];
    })).toEqual([
      ["daily-2026-08-14", COMPLETED_AT],
      ["daily-2026-08-14", COMPLETED_AT],
    ]);
    const afterRetry = await readPointer(store);
    expect(afterRetry.current).toBe(afterFirst.current);
    expect(afterRetry.previous).toBe(seedId);
  });
});

describe("daily fresh-run retry publish", () => {
  it("publishes the fresh run's persisted start time so a same-day retry replays it and keeps the previous snapshot", async () => {
    const { store } = inMemoryObjectStore();
    const publishQuery = fakeTableRows({ bangumi: [{ id: "w1" }] });
    await publishSnapshot(
      { query: publishQuery, store },
      { sourceRunId: "daily-2026-08-13", createdAt: "2026-08-13T00:00:00.000Z" },
    );
    const seedId = (await readPointer(store)).current;
    expect(seedId).toEqual(expect.any(String));
    const runQuery = statefulRunQuery(DB_STARTED_AT_MS);
    const results: PublishResult[] = [];
    const clock = { callMs: FIRST_CALL_MS };
    const ports = retryPorts(store, publishQuery, runQuery, results, clock);

    await publishAfterRun(store, ports);
    const afterFirst = await readPointer(store);
    expect(afterFirst.current).not.toBe(seedId);
    expect(afterFirst.previous).toBe(seedId);
    clock.callMs = RETRY_CALL_MS;
    await publishAfterRun(store, ports);

    const persistedAt = new Date(DB_STARTED_AT_MS).toISOString();
    expect(results).toHaveLength(2);
    expect(results.map((result) => published(result).replayed)).toEqual([false, true]);
    expect(results.map((result) => {
      const { sourceRunId, createdAt } = published(result).snapshot;
      return [sourceRunId, createdAt];
    })).toEqual([
      ["daily-2026-08-14", persistedAt],
      ["daily-2026-08-14", persistedAt],
    ]);
    const afterRetry = await readPointer(store);
    expect(afterRetry.current).toBe(afterFirst.current);
    expect(afterRetry.previous).toBe(seedId);
  });
});

const DB_STARTED_AT_MS = FIRST_CALL_MS + 5000;

interface StoredRun {
  status: string;
  started_at: Date;
  published_versions: Record<string, number>;
  failures: unknown[];
}

/** A catalog_runs store whose INSERT stamps started_at from the database clock, not the caller's. */
function statefulRunQuery(dbStartedAtMs: number): CatalogPrisma {
  const rows = new Map<string, StoredRun>();
  const seam: CatalogPrisma = {
    builder: catalogClient().sql,
    executor: { query: (plan) => Promise.resolve(applyRunPlan(rows, plan, dbStartedAtMs) as readonly never[]) },
    transaction: (fn) => Promise.resolve(fn(seam)),
  };
  return seam;
}

interface PlanAst {
  kind: string;
  table?: { name?: string };
  from?: { name?: string };
  set?: Record<string, { value?: unknown }>;
}

function applyRunPlan(
  rows: Map<string, StoredRun>,
  plan: { readonly ast: unknown },
  dbStartedAtMs: number,
): readonly unknown[] {
  const ast = plan.ast as PlanAst;
  if ((ast.table?.name ?? ast.from?.name) !== "catalog_runs") return [];
  const runId = runIdOf(plan);
  if (runId === undefined) return [];
  return dispatchRunPlan(rows, ast, runId, dbStartedAtMs);
}

function dispatchRunPlan(
  rows: Map<string, StoredRun>,
  ast: PlanAst,
  runId: string,
  dbStartedAtMs: number,
): readonly unknown[] {
  const stored = rows.get(runId);
  if (ast.kind === "select") return selectStoredRun(stored);
  if (ast.kind === "insert") return insertStoredRun(rows, runId, dbStartedAtMs);
  if (ast.kind === "update") return stored === undefined ? [] : updateStoredRun(stored, runId, ast.set ?? {});
  return [];
}

function selectStoredRun(stored: StoredRun | undefined): readonly unknown[] {
  return stored === undefined ? [] : [stored];
}

function runIdOf(plan: { readonly ast: unknown }): string | undefined {
  return planParams(plan).find((value): value is string => typeof value === "string" && value.startsWith("daily-"));
}

function insertStoredRun(rows: Map<string, StoredRun>, runId: string, dbStartedAtMs: number): readonly unknown[] {
  const row: StoredRun = { status: "running", started_at: new Date(dbStartedAtMs), published_versions: {}, failures: [] };
  rows.set(runId, row);
  return [{ run_id: runId, started_at: row.started_at }];
}

function updateStoredRun(stored: StoredRun, runId: string, set: Record<string, { value?: unknown }>): readonly unknown[] {
  if (Object.keys(set).length === 1 && set.status?.value === "running") {
    return [{ run_id: runId, started_at: stored.started_at }];
  }
  stored.status = typeof set.status?.value === "string" ? set.status.value : stored.status;
  return [];
}
