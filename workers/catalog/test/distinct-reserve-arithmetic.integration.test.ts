/**
 * Integration regression for the daily reserve's arithmetic (r7 fix 1) and
 * the stop-time budget evidence (r7 fix 3), on disposable Postgres:
 *
 * `published_versions` is the truth — what the run actually delivered —
 * while `budget_used` counts ATTEMPTS: a work whose Bangumi fetch failed
 * spent budget but settled nothing, so reserving off `workUsed` shrinks the
 * reserve by failures the resume still has to redo. The reserve is the
 * ceiling minus the PUBLISHED count, and a run that stops on exhaustion
 * persists the stop's own spend rather than the stale pre-stop usage.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { dailyReserveNeeded } from "../src/ingest/daily-distinct";
import { runDailyIngestWith, type RunPlan, type RunPolicy } from "../src/ingest/daily-run";
import { catalogPorts } from "../src/ingest/catalog-daily-run";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import { stubEgressSigningKey } from "./egress-stub";
import type pg from "pg";

const DAY = "2026-12-28";
const CAP = 35;

let seams: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
}, 120_000);

afterAll(async () => {
  await seams.dispose();
});

/**
 * Seed the day's daily run row with the evidence a real run leaves: its
 * status, the works it PUBLISHED, and its budget usage — which counts the
 * failures too. When `workUsed` exceeds `published`, the difference is the
 * failures: budget spent on works that settled nothing.
 */
async function seedRunEvidence(status: string, published: number, workUsed: number): Promise<void> {
  const versions = JSON.stringify(Object.fromEntries(Array.from({ length: published }, (_, index) => ["settled-" + String(index), 1])));
  const budget = JSON.stringify({ workUsed, requestUsed: workUsed * 2 });
  await pool.query(
    "INSERT INTO catalog_runs (run_id, status, published_versions, budget_used) VALUES ($1, $2, $3::jsonb, $4::jsonb)",
    ["daily-" + DAY, status, versions, budget],
  );
}

databaseDescribe("the reserve counts published versions, never the budget", () => {
  it("a partial run with 34 published and one Bangumi failure reserves exactly one slot", async () => {
    await truncateCatalogPool(pool);
    // workUsed is 35 — the failures counted — but 34 keys are what the day
    // settled. Reserving off the budget would conclude zero slots are owed
    // and let the ceiling overshoot on the very work the resume must redo.
    await seedRunEvidence("partial", 34, 35);
    expect(await dailyReserveNeeded(query, DAY)).toBe(CAP - 34);
  }, 60_000);

  it("a run with zero published and five Bangumi failures still owes the entire day cap", async () => {
    await truncateCatalogPool(pool);
    // Every attempt failed at the subject fetch: budget spent, nothing
    // published. The reserve is the full 35 — nothing it paid for was ever
    // delivered, and every one of those works is owed to the resume.
    await seedRunEvidence("failed", 0, 5);
    expect(await dailyReserveNeeded(query, DAY)).toBe(CAP);
  }, 60_000);
});

databaseDescribe("the exhaustion stop persists its own spend", () => {
  it("a denial stop records the subject request it cost — not the stale pre-stop usage", async () => {
    await truncateCatalogPool(pool);
    // The subject answers (one request), the reservation denies — the
    // stop's evidence must carry that subject request. Before r7 fix 3 the
    // exhausted branch broke with the pre-stop snapshot, losing the denial's
    // own spend: budget_used stayed zero even though the upstream saw one.
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work" });
      if (url.includes("/anitabi/points/")) return relayedResponse([]);
      throw new Error(`unexpected upstream url: ${url}`);
    });
    const policy: RunPolicy = {
      staleRunningMs: 15 * 60_000,
      tierIntervals: { high: 86_400_000, medium: 604_800_000, low: 2_592_000_000 },
      newWorkCap: 5,
      keepHistory: 2,
      budget: { workLimit: 5, requestLimit: 20 },
    };
    const runId = "daily-stop-evidence";
    const ports = catalogPorts(query, runId, policy.keepHistory, {
      egressSigningKey: stubEgressSigningKey(),
      reserveWork: () => Promise.resolve("denied" as const),
      retry: { attempts: 1 },
    });
    const runPlan: RunPlan = {
      runId,
      epochMs: 1_723_000_000_000,
      discovery: [{ source: "current_season", bangumiIds: ["990001"] }],
      knownIds: new Set(),
      tiered: [{ bangumiId: "990001", tier: "high", lastIngestedAtMs: null }],
      policy,
    };
    await runDailyIngestWith(ports, runPlan);
    const { rows } = await pool.query<{ budget_used: { workUsed: number; requestUsed: number } }>(
      "SELECT budget_used FROM catalog_runs WHERE run_id = $1",
      [runId],
    );
    // No work dimension — the denial never commits one — but the subject
    // request the stop cost is there: one request, exactly what upstream saw.
    expect(rows[0]?.budget_used).toEqual(expect.objectContaining({ workUsed: 0, requestUsed: 1 }));
  }, 60_000);
});
