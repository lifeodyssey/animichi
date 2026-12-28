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
  runDaily, seedDailyCatalog, truncateSettlementPlane,
} from "./settlement-daily-fixture";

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
});
