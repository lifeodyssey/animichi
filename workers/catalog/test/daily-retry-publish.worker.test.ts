/**
 * Same-day retry of a completed daily run republishes nothing: the completed
 * run's persisted start time is the publish task key, so the second call
 * replays the first snapshot and leaves current/previous untouched.
 */
import { describe, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { catalogDailyRun } from "../src/ingest/catalog-daily-run";
import { dailyPolicy } from "../src/operational-config";
import { publishAfterRun } from "../src/publish/daily-snapshot";
import { readPointer } from "../src/publish/pointer";
import type { ObjectStore } from "../src/publish/object-store";
import { publishSnapshot, type PublishResult } from "../src/publish/snapshot";
import { gcSnapshots } from "../src/publish/snapshot-gc";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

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
