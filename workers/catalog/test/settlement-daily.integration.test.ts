/**
 * The daily settlement suites over disposable Postgres; the fixture module
 * `./settlement-daily-fixture` owns the wiring and the seeding.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { jsonResponse, stubFetch } from "./integration-upstream-stubs";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { databaseDescribe } from "./integration-db";
import {
  assertCountsMatchDatabase, onlySettlement, openSettlementPlane,
  runDaily, seedDailyCatalog, settlementPool, settlementQuery, truncateSettlementPlane,
} from "./settlement-daily-fixture";
import { emitMirroredImport } from "./settlement-import-mirror";
import type { ObjectStore } from "../src/publish/object-store";
import type { Settlement } from "./settlement-daily-fixture";
import { createScheduledHandler } from "../src/scheduled/ingest-schedule";
import { DAILY_DISCOVER_CRON } from "../src/cron-config";
import { planeDatabaseUrl } from "./integration-db";
import { stubEgressSigningKey } from "./egress-stub";
import { catalogDailyRun } from "../src/ingest/catalog-daily-run";
import { dailyPolicy } from "../src/operational-config";
import { productionDeps } from "./settlement-daily-fixture";
import type { TieredWork } from "../src/ingest/tiers";

/** Run the production cron pass with the scan input a faithful inventory tiers: exactly `dueIds`, nothing else. */
async function runDailyScanning(
  store: ReturnType<typeof inMemoryObjectStore> | null,
  sink: (line: string) => void,
  dueIds: readonly string[],
): Promise<void> {
  const deps = productionDeps(store, sink);
  const tiered: TieredWork[] = dueIds.map((bangumiId) => ({ bangumiId, tier: "high", lastIngestedAtMs: null }));
  await createScheduledHandler({
    ...deps,
    runDailyIngest: (q, upstream) => catalogDailyRun(q, Date.now(),
      { discovery: [], knownIds: new Set(dueIds), tiered }, dailyPolicy(), upstream),
  })(
    { cron: DAILY_DISCOVER_CRON },
    { DATABASE_URL: planeDatabaseUrl(), ENVIRONMENT: "production", INGEST_SIGNING_KEY: stubEgressSigningKey() },
  );
}

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;
    constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; }
  },
}));

let disposePlane: () => Promise<void>;
beforeAll(async () => { disposePlane = await openSettlementPlane(); }, 120_000);
beforeEach(() => truncateSettlementPlane());
afterAll(() => disposePlane());

/** Seed works already complete in the catalog: a row, one located point and its provenance — never part of any scan. */
async function seedPreexistingWorks(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    await settlementPool().query("INSERT INTO bangumi (id, title) VALUES ($1, $2)", [id, "pre " + id]);
    await settlementPool().query(
      "INSERT INTO points (id, bangumi_id, name, episode, time_seconds, location)"
        + " VALUES ($1, $2, 'gate', 3, 42, ST_SetSRID(ST_MakePoint(139.6, 36.1), 4326)::geography)", ["pp" + id, id],
    );
    await settlementPool().query(
      "INSERT INTO catalog_provenance (scope, entity_id, work_id, source)"
        + " VALUES ('work', $1, $1, 'bangumi'), ('point', $2, $1, 'anitabi')", [id, "pp" + id],
    );
  }
}

/** The staging mirror of one activated daily settlement: the import's counts and snapshot scope are the production line's snapshot scope. */
async function assertDailyShadowMirror(store: ObjectStore, settlement: Settlement): Promise<void> {
  await truncateSettlementPlane();
  const importLines: string[] = [];
  await emitMirroredImport(settlementQuery(), store, importLines);
  const mirrored = onlySettlement(importLines);
  expect(mirrored).toMatchObject({
    kind: "import", imported: true, activated: true,
    committedWorks: settlement.snapshotWorks, snapshotWorks: settlement.snapshotWorks,
    snapshotPoints: settlement.snapshotPoints, snapshotProvenance: settlement.snapshotProvenance,
    snapshotId: settlement.snapshotId, sourceRunId: settlement.runId,
  });
}

databaseDescribe("daily settlement over the real cron pass", () => {
  it("reports verified counts matching the database and the activated manifest", async () => {
    const ids = ["6001", "6002"];
    await seedDailyCatalog(ids);
    const lines: string[] = [];
    const store = inMemoryObjectStore();
    await runDaily(store, (line) => { lines.push(line); });

    const settlement = onlySettlement(lines);
    expect(settlement).toMatchObject({
      kind: "daily", scanned: true, activated: true, imported: false,
      due: ids.length, attempted: ids.length, failures: 0, batch: null,
    });
    expect(settlement.runId).toBe(settlement.sourceRunId);
    expect(settlement.snapshotId).toMatch(/^snap-/);
    await assertCountsMatchDatabase(settlement, ids);
  }, 120_000);

  it("a zero-candidate day is a genuine empty scan, not a skipped batch", async () => {
    const lines: string[] = [];
    stubFetch((url) => {
      if (url.includes("/calendar")) return jsonResponse([]);
      throw new Error(`unexpected upstream url: ${url}`);
    });
    await runDaily(null, (line) => { lines.push(line); });
    const settlement = onlySettlement(lines);
    expect(settlement).toMatchObject({
      kind: "daily", due: 0, attempted: 0, scanned: true,
      committedWorks: 0, points: 0, provenance: 0, activated: false, failures: 0,
    });
  }, 120_000);

  it("run-scoped counts stay the run's own while the snapshot scope covers the whole catalog, mirrored by the staging import", async () => {
    // Three pre-existing works, complete in the catalog; only the two stale
    // ones enter today's scan — the daily inventory hands the run its
    // selection, and the settlement must count the RUN, never the catalog.
    await seedPreexistingWorks(["7001", "7002", "7003"]);
    const ids = ["6001", "6002"];
    await seedDailyCatalog(ids);
    const lines: string[] = [];
    const store = inMemoryObjectStore();
    await runDailyScanning(store, (line) => { lines.push(line); }, ids);

    const settlement = onlySettlement(lines);
    expect(settlement).toMatchObject({ due: 2, committedWorks: 2, activated: true });
    expect(settlement.snapshotWorks).toBe(5);
    expect(settlement.snapshotPoints).toBeGreaterThan(settlement.points);
    expect(settlement.snapshotProvenance).toBeGreaterThan(settlement.provenance);

    await assertDailyShadowMirror(store.store, settlement);
  }, 120_000);
});
