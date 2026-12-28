/**
 * Integration regression for the budget accounting of a Bangumi subject
 * failure (r6 fix): the subject request WAS spent and the work WAS attempted,
 * so the budget must say so — `spendWork(budget, 1)` — while the distinct-work
 * ledger stays untouched (the work never reached the Anitabi boundary) and no
 * egress request ever left. The r5 ordering spent nothing at all, collapsing
 * a real failed attempt into the no-op accounting shape.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { ingestRunWork } from "../src/ingest/run-ingest";
import { Budget } from "../src/ingest/budgets";
import { listLedgerWorkIds } from "../src/ingest/daily-distinct";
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
let seams: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
}, 120_000);

afterAll(async () => {
  await seams.dispose();
});

/** The subject's 503 answer, with any other route an error. */
function subjectDown(requested: string[]): void {
  stubFetch((url) => {
    requested.push(url);
    if (url.includes("/v0/subjects/")) {
      return new Response(JSON.stringify({ error: "downstream" }), { status: 503, headers: { "content-type": "application/json" } });
    }
    throw new Error(`the egress must never be called: ${url}`);
  });
}

/** One work's run ingest under the given upstream shape. */
async function ingestOne(workId: string, budget: Budget, reserveWork: () => Promise<"admitted">): Promise<string> {
  const outcome = await ingestRunWork(query, workId, "daily-" + DAY, budget, {
    egressSigningKey: stubEgressSigningKey(),
    reserveWork,
    retry: { attempts: 1 },
  });
  return outcome.outcome;
}

databaseDescribe("the subject failure's budget accounting", () => {
  it("charges one attempted work and one bangumi request, with zero ledger slots and zero egress calls", async () => {
    await truncateCatalogPool(pool);
    const requested: string[] = [];
    subjectDown(requested);
    let reservations = 0;
    const reserveWork = () => {
      reservations += 1;
      return Promise.resolve("admitted" as const);
    };
    const budget = new Budget({ workLimit: 35, requestLimit: 400 });

    expect(await ingestOne("461001", budget, reserveWork)).toBe("fetchFailed");
    expect(budget.usage().workUsed).toBe(1);
    expect(budget.usage().requestUsed).toBe(1);
    expect(reservations).toBe(0);
    expect((await listLedgerWorkIds(query, DAY)).size).toBe(0);
    expect(requested.filter((url) => url.includes("/anitabi/points/"))).toEqual([]);
    expect(requested.filter((url) => url.includes("/v0/subjects/"))).toHaveLength(1);
  }, 60_000);

});

databaseDescribe("the denied and admitted budget accounting", () => {
  it("a denied admission charges the subject request but not the work dimension", async () => {
    await truncateCatalogPool(pool);
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work" });
      if (url.includes("/anitabi/points/")) return relayedResponse([]);
      throw new Error(`unexpected upstream url: ${url}`);
    });
    const budget = new Budget({ workLimit: 35, requestLimit: 400 });

    const outcome = await ingestRunWork(query, "461002", "daily-" + DAY, budget, {
      egressSigningKey: stubEgressSigningKey(),
      reserveWork: () => Promise.resolve("denied" as const),
    });
    expect(outcome.outcome).toBe("exhausted");
    // The subject request happened — the request dimension says so — but the
    // work dimension does not: exhausted is the resumable stop, and a stopped
    // work is owed back to the run, never an attempt it must not retry.
    expect(budget.usage().requestUsed).toBe(1);
    expect(budget.usage().workUsed).toBe(0);
  }, 60_000);

  it("an admitted work still charges one work and both requests", async () => {
    await truncateCatalogPool(pool);
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work" });
      if (url.includes("/anitabi/points/")) return relayedResponse([]);
      throw new Error(`unexpected upstream url: ${url}`);
    });
    const budget = new Budget({ workLimit: 35, requestLimit: 400 });
    const outcome = await ingestRunWork(query, "461003", "daily-" + DAY, budget, {
      egressSigningKey: stubEgressSigningKey(),
      reserveWork: () => Promise.resolve("admitted" as const),
    });
    expect(outcome.outcome).toBe("empty");
    expect(budget.usage().workUsed).toBe(1);
    expect(budget.usage().requestUsed).toBe(2);
  }, 60_000);
});
