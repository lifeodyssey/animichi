/**
 * The shared fixture of the `catalog_settlement` launch/import/canary suites:
 * the plane lifecycle, the launch cron wiring, the healthy launch upstream and
 * the settlement-line extraction. Not a test file — the suites import it.
 */
import pg from "pg";
import { expect, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { createScheduledHandler, ingestOnPass, type CronDependencies } from "../src/scheduled/ingest-schedule";
import { listDoneBangumiIds, listDrainableBangumiIds, listStaleBangumiIds } from "../src/ingest/cron-queries";
import { runDailyJob, SNAPSHOT_KEEP } from "../src/scheduled/cron-jobs";
import { publishSnapshot } from "../src/publish/snapshot";
import { gcSnapshots } from "../src/publish/snapshot-gc";
import { TTL_REFRESH_CRON } from "../src/cron-config";
import {
  openPlaneSeams, planeDatabaseUrl, truncateCatalogPool, type PlaneSeams,
} from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import { stubEgressSigningKey } from "./egress-stub";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;
    constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; }
  },
}));

export const SLOT_A_MS = Date.UTC(2026, 11, 28, 8, 17);
export const SLOT_B_MS = Date.UTC(2026, 11, 28, 10, 17);
export const SLOT_C_MS = Date.UTC(2026, 11, 28, 12, 17);
export const DAY2_SLOT_A_MS = Date.UTC(2026, 11, 29, 8, 17);
export const DAY2_SLOT_C_MS = Date.UTC(2026, 11, 29, 12, 17);

let seams: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

/** Open the plane and expose it to this fixture's wiring; the suite owns the dispose. */
export async function openLaunchPlane(): Promise<() => Promise<void>> {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
  return () => seams.dispose();
}

/** The plane's SQL pool for seeds and assertions the fixture does not own. */
export function launchPool(): pg.Pool {
  return pool;
}

/** The plane's catalog query for direct pipeline calls. */
export function launchQuery(): CatalogPrisma {
  return query;
}

/** Reset the catalog tables between examples. */
export async function truncateLaunchPlane(): Promise<void> {
  await truncateCatalogPool(pool);
}

export function settlements(lines: readonly string[]): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as { event: string })
    .filter((record) => record.event === "catalog_settlement");
}

export function onlySettlement(lines: readonly string[]): Record<string, unknown> {
  const found = settlements(lines);
  expect(found).toHaveLength(1);
  const [settlement] = found;
  if (settlement === undefined) throw new Error("unreachable: the length was pinned");
  return settlement;
}

/** The upstream answers every launch work with its own distinct coordinate. */
export function healthyUpstream(): void {
  const spread = new Map<string, number>();
  stubFetch((url) => {
    if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Launch Work", name_cn: "发布作品", eps: 12 });
    if (url.includes("/anitabi/points/")) {
      const id = url.split("/anitabi/points/")[1] ?? "";
      if (!spread.has(id)) spread.set(id, spread.size);
      const offset = (spread.get(id) ?? 0) / 100;
      return relayedResponse([{ id: "gate-" + id, name: "正門", lat: 34.6571 + offset, lng: 135.9486 + offset, ep: 1, s: 30 }]);
    }
    throw new Error(`unexpected upstream url: ${url}`);
  });
}

export function launchDeps(store: ReturnType<typeof inMemoryObjectStore>, sink: (line: string) => void, slotMs: number): CronDependencies {
  return {
    connectPrisma: () => Promise.resolve({ query, dispose: () => Promise.resolve() }),
    ingestBangumi: ingestOnPass,
    listDoneBangumiIds,
    listDrainableBangumiIds,
    listStaleBangumiIds,
    runDailyIngest: (q, upstream) => runDailyJob(q, upstream),
    snapshotStore: () => store.store,
    publishRun: (q, s, sourceRunId, createdAt) => publishSnapshot({ query: q, store: s }, { sourceRunId, createdAt }),
    gcSnapshots: (s) => gcSnapshots(s, SNAPSHOT_KEEP),
    importSource: () => null,
    runImport: () => Promise.resolve({ status: "invalid", reason: "unused" }),
    releaseMode: "launch-first-fill",
    settlementSink: sink,
    nowMs: () => slotMs + 60_000,
  };
}

export async function runLaunchSlot(store: ReturnType<typeof inMemoryObjectStore>, sink: (line: string) => void, slotMs: number): Promise<void> {
  await createScheduledHandler(launchDeps(store, sink, slotMs))(
    { cron: TTL_REFRESH_CRON, scheduledTime: slotMs },
    { DATABASE_URL: planeDatabaseUrl(), ENVIRONMENT: "production", INGEST_SIGNING_KEY: stubEgressSigningKey() },
  );
}
