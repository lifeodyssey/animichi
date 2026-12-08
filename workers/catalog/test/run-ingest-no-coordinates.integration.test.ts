/**
 * The daily run's per-work ingest over the real schema: a work whose fetched
 * points carry no coordinates is a pipeline failure that names them, never an
 * ingested work. The 06:00 run would otherwise record a success for a work it
 * published nothing for, and its next look at the work would be a week later.
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { Budget } from "../src/ingest/budgets";
import type { RunWorkOutcome } from "../src/ingest/daily-run";
import { ingestRunWork } from "../src/ingest/run-ingest";
import type { AnitabiPoint } from "../src/ingest/sources";
import { stubEgressSigningKey } from "./egress-stub";
import { databaseDescribe, openPlaneSeams, truncateCatalogPool, type PlaneSeams } from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";

const WORK = "930276";

/** The upstream's answer: every point, and not one coordinate. */
const COORDLESS: AnitabiPoint[] = [
  { id: "p1", name: "大吉山", image: "/p1.jpg", ep: 1, s: 60 },
  { id: "p2", name: "宇治橋", image: "/p2.jpg", ep: 1, s: 120 },
  { id: "p3", name: "平等院", image: "/p3.jpg", ep: 3, s: 240 },
];

let seams: PlaneSeams;

/** Ingest one work, as the daily run does, while its upstream lists `listed`. */
function ingest(listed: readonly AnitabiPoint[], workId = WORK): Promise<RunWorkOutcome> {
  stubFetch((url) => (url.includes("/v0/subjects/") ? jsonResponse({ name: `work ${workId}` }) : relayedResponse(listed)));
  const budget = new Budget({ workLimit: 5, requestLimit: 10 });
  return ingestRunWork(seams.query, workId, "daily-no-coordinates", budget, {
    egressSigningKey: stubEgressSigningKey(),
  });
}

/** What a failed pipeline reports, or null when the work did not fail there. */
function pipelineReason(outcome: RunWorkOutcome): string | null {
  return outcome.outcome === "pipelineFailed" ? outcome.reason : null;
}

/** How many points the work serves. */
async function pointCount(): Promise<number> {
  const { rows } = await seams.pool.query<{ count: number }>(
    "select count(*)::int as count from points where bangumi_id = $1",
    [WORK],
  );
  return rows[0]?.count ?? 0;
}

beforeAll(async () => {
  seams = await openPlaneSeams();
  await truncateCatalogPool(seams.pool);
}, 120_000);

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await seams.dispose();
});

databaseDescribe("the daily run's per-work ingest over a coordinate-less answer", () => {
  it("reports a pipeline failure naming the points it was sent", async () => {
    const outcome = await ingest(COORDLESS);

    expect(outcome).toMatchObject({ outcome: "pipelineFailed", stage: "enrich" });
    expect(pipelineReason(outcome)).toContain("3 points");
    expect(await pointCount()).toBe(0);
  });

  it("still ingests a work whose points carry coordinates", async () => {
    const outcome = await ingest([
      { id: "q1", name: "spot", lat: 34.8894, lng: 135.8077, ep: 1, s: 60 },
      { id: "q2", name: "spot", geo: [34.8932, 135.8073], ep: 2, s: 120 },
    ]);

    expect(outcome).toEqual({ outcome: "ingested" });
    expect(await pointCount()).toBe(2);
  });
});
