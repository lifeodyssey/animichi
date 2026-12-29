/**
 * The daily settlement suites over disposable Postgres; the fixture module
 * `./settlement-daily-fixture` owns the wiring and the seeding.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { databaseDescribe } from "./integration-db";
import {
  onlySettlement, openSettlementPlane, runDaily, runDailyWithFirstPublishSuppressed, seedDailyCatalog,
  settlementPool, settlements, truncateSettlementPlane,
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

/** Attempt one's settlement: scanned, committed, no activation — the suppressed publish is exactly why. */
function expectFirstAttempt(first: ReturnType<typeof onlySettlement>): void {
  expect(first).toMatchObject({
    due: 2, attempted: 2, committedWorks: 2, activated: false, scanned: true,
  });
}

/** The retry settlement's contract: zero upstream ingests, due derived from the run row, the fresh activation verified against the live manifest. */
function expectRetrySettlement(retry: ReturnType<typeof onlySettlement>): void {
  expect(retry).toMatchObject({
    kind: "daily", due: 2, attempted: 0, committedWorks: 2,
    scanned: false, activated: true, failures: 0,
  });
  expect(retry.sourceRunId).toBe(retry.runId);
  expect(retry.runId).toMatch(/^daily-\d{4}-\d{2}-\d{2}$/);
  expect(retry.snapshotWorks).toBe(2);
  expect(retry.snapshotPoints).toBe(2);
  expect(retry.snapshotProvenance).not.toBeNull();
  expect(retry.snapshotId).toContain(retry.runId);
}

databaseDescribe("daily settlement edge cases", () => {
  it("a re-delivery of a completed day emits nothing new", async () => {
    const ids = ["6003"];
    await seedDailyCatalog(ids);
    const lines: string[] = [];
    await runDaily(null, (line) => { lines.push(line); });
    expect(settlements(lines).length).toBe(1);
    await runDaily(null, (line) => { lines.push(line); });
    expect(settlements(lines).length).toBe(1);
  }, 120_000);

  it("a same-day retry that activates after a failed first publish settles the run row's evidence", async () => {
    const ids = ["6010", "6011"];
    await seedDailyCatalog(ids);
    const store = inMemoryObjectStore();
    const firstLines: string[] = [];
    const retryLines: string[] = [];
    await runDailyWithFirstPublishSuppressed(store,
      (line) => { firstLines.push(line); },
      (line) => { retryLines.push(line); });

    expectFirstAttempt(onlySettlement(firstLines));
    expectRetrySettlement(onlySettlement(retryLines));
  }, 240_000);

  it("a work whose pipeline rolled back counts nothing", async () => {
    await settlementPool().query("INSERT INTO bangumi (id, title) VALUES ('6004', 'broken')");
    await settlementPool().query("INSERT INTO raw_anitabi (work_id, payload, fetched_at) VALUES ('6004', '[]'::jsonb, now() - interval '2 days')");
    stubFetch((url) => {
      if (url.includes("/calendar")) return jsonResponse([]);
      if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work", eps: 12 });
      if (url.includes("/anitabi/points/")) return relayedResponse([{ id: "pt-broken", name: "nowhere", ep: 1, s: 30 }]);
      throw new Error(`unexpected upstream url: ${url}`);
    });
    const lines: string[] = [];
    await runDaily(null, (line) => { lines.push(line); });
    const settlement = onlySettlement(lines);
    expect(settlement).toMatchObject({ due: 1, attempted: 1, committedWorks: 0, points: 0, provenance: 0 });
  }, 120_000);

  it("a throwing settlement sink never corrupts the run or the activation", async () => {
    const ids = ["6005"];
    await seedDailyCatalog(ids);
    const store = inMemoryObjectStore();
    await runDaily(store, () => { throw new Error("otlp dropped"); });
    const { rows } = await settlementPool().query<{ status: string }>(
      "SELECT status FROM catalog_runs WHERE run_id LIKE 'daily-%' ORDER BY run_id DESC LIMIT 1",
    );
    expect(rows[0]?.status).toBe("complete");
    expect(store.keys().some((key) => key.includes("pointer"))).toBe(true);
    const { rows: committed } = await settlementPool().query<{ n: string }>("SELECT count(*) AS n FROM points WHERE bangumi_id = ANY($1)", [ids]);
    expect(Number(committed[0]?.n)).toBeGreaterThan(0);
  }, 120_000);
});
