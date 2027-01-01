import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { LAUNCH_BATCH_A, launchRunId } from "../src/ingest/launch-works";
import { runLaunchBatch } from "../src/scheduled/launch-catalog";
import { beginRunRow, claimRunRowExclusive } from "../src/ingest/run-store";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import { stubEgressSigningKey } from "./egress-stub";
import type pg from "pg";

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const DAY = "2026-12-28";
const RUN_A = launchRunId(DAY, "a");
const EPOCH = Date.UTC(2026, 11, 28, 8, 17);

let seams: PlaneSeams;
let rival: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  rival = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
}, 120_000);

afterAll(async () => {
  await Promise.all([seams.dispose(), rival.dispose()]);
});

function countUpstream(): { readonly calls: { subjects: string[]; points: string[] } } {
  const subjects: string[] = [];
  const points: string[] = [];
  const spread = new Map<string, number>();
  stubFetch((url) => {
    if (url.includes("/v0/subjects/")) {
      subjects.push(url);
      return jsonResponse({ name: "Launch Work", eps: 12 });
    }
    if (url.includes("/anitabi/points/")) {
      points.push(url);
      const id = url.split("/anitabi/points/")[1] ?? "";
      if (!spread.has(id)) spread.set(id, spread.size);
      const offset = (spread.get(id) ?? 0) / 100;
      return relayedResponse([{ id: "gate-" + id, name: "正門", lat: 34.6571 + offset, lng: 135.9486 + offset, ep: 1, s: 30 }]);
    }
    throw new Error(`unexpected upstream url: ${url}`);
  });
  return { calls: { subjects, points } };
}

const upstream = { egressSigningKey: stubEgressSigningKey() };

/**
 * Stub the upstream so every points call answers `status` with exactly
 * `headers` — no marker is added here, so a case that wants an unmarked
 * response simply passes headers without one — and hand back the points count.
 */
function stubPointsResponse(status: number, headers: Headers): () => number {
  let pointsCalls = 0;
  stubFetch((url) => {
    if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Launch Work" });
    if (url.includes("/anitabi/points/")) {
      pointsCalls += 1;
      return new Response(null, { status, headers });
    }
    throw new Error(`unexpected upstream url: ${url}`);
  });
  return () => pointsCalls;
}

databaseDescribe("the launch batch exactly-once claim", () => {
  it("two concurrent deliveries of one slot produce one batch of upstream calls between them", async () => {
    await truncateCatalogPool(pool);
    const counter = countUpstream();
    const [first, second] = await Promise.all([
      runLaunchBatch(query, RUN_A, LAUNCH_BATCH_A, upstream, EPOCH),
      runLaunchBatch(rival.query, RUN_A, LAUNCH_BATCH_A, upstream, EPOCH),
    ]);
    expect([first.reason, second.reason]).toContain("already_claimed");
    const totals = [first, second].map((result) => result.attempted).sort((a, b) => a - b);
    expect(totals).toEqual([0, LAUNCH_BATCH_A.length]);
    // Exactly seven works fetched once each — never fourteen, never twice.
    expect(counter.calls.points).toHaveLength(LAUNCH_BATCH_A.length);
    expect(new Set(counter.calls.points).size).toBe(LAUNCH_BATCH_A.length);
  }, 120_000);

  it("a row in ANY status declines the same-day delivery with zero upstream calls", async () => {
    await truncateCatalogPool(pool);
    for (const status of ["running", "partial", "failed", "complete"]) {
      await truncateCatalogPool(pool);
      await pool.query("INSERT INTO catalog_runs (run_id, status, started_at) VALUES ($1, $2, now())", [RUN_A, status]);
      const counter = countUpstream();
      const result = await runLaunchBatch(query, RUN_A, LAUNCH_BATCH_A, upstream, EPOCH);
      expect(result).toMatchObject({ attempted: 0, ingested: 0, skipped: 0, failed: 0, reason: "already_claimed" });
      expect(counter.calls.points).toHaveLength(0);
    }
  }, 120_000);

  it("a crashed batch's running row is never reclaimed in place — no same-day retry", async () => {
    await truncateCatalogPool(pool);
    await pool.query("INSERT INTO catalog_runs (run_id, status, started_at) VALUES ($1, 'running', now() - interval '10 hours')", [RUN_A]);
    const counter = countUpstream();
    const result = await runLaunchBatch(query, RUN_A, LAUNCH_BATCH_A, upstream, EPOCH);
    expect(result.attempted).toBe(0);
    expect(counter.calls.points).toHaveLength(0);
    const { rows } = await pool.query("SELECT status FROM catalog_runs WHERE run_id = $1", [RUN_A]);
    expect((rows as { status: string }[])[0]?.status).toBe("running");
  }, 60_000);

  it("the daily run's same-day UPDATE-takeover resume is untouched", async () => {
    await truncateCatalogPool(pool);
    await pool.query("INSERT INTO catalog_runs (run_id, status) VALUES ($1, 'partial')", ["daily-" + DAY]);
    // The resumable daily claim still takes a non-running row over…
    const dailyClaim = await beginRunRow(query, "daily-" + DAY);
    expect(dailyClaim).not.toBe(false);
    // …while the launch-exclusive claim declines the same shape of row.
    await pool.query("INSERT INTO catalog_runs (run_id, status) VALUES ($1, 'partial')", [RUN_A]);
    expect(await claimRunRowExclusive(query, RUN_A)).toBe(false);
  }, 60_000);
});

const refusalReasons = {
  "rate-limit": "egress_refused", ceiling: "egress_ceiling", auth: "egress_refused", configuration: "egress_refused",
  "no-such-operation": "egress_refused", "method-not-allowed": "egress_refused", "upstream-timeout": "work_failures",
};

databaseDescribe("the launch batch upstream retry policy", () => {
  it.each([
    ["relayed-upstream", "rate-limit", 429, 1],
    ["refused-here", "ceiling", 429, 1],
    ["refused-here", "auth", 401, 1],
    ["refused-here", "configuration", 503, 1],
    ["refused-here", "no-such-operation", 404, 1],
    ["refused-here", "method-not-allowed", 405, 1],
    ["refused-here", "upstream-timeout", 504, 7],
  ] as const)("%s %s (HTTP %i) spends %i work attempts", async (marker, reason, status, expected) => {
    await truncateCatalogPool(pool);
    // Every row of this table is a MARKED response, so the marker header is
    // built unconditionally; the unmarked shape is its own case below.
    const pointsCalls = stubPointsResponse(status, new Headers({ "retry-after": "0", "x-egress-response": marker, "x-egress-refusal": reason }));
    const result = await runLaunchBatch(query, RUN_A, LAUNCH_BATCH_A, upstream, EPOCH);
    expect(result).toMatchObject({ attempted: expected, failed: expected });
    expect(result.reason).toBe(refusalReasons[reason]);
    expect(pointsCalls()).toBe(expected);
    const ledger = await pool.query<{ failures: unknown }>("SELECT failures FROM catalog_runs WHERE run_id = $1", [RUN_A]);
    expect(ledger.rows[0]?.failures).toHaveLength(expected);
  }, 60_000);

  it("a Bangumi 503 costs exactly two subject transport calls", async () => {
    await truncateCatalogPool(pool);
    let subjectCalls = 0;
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) {
        subjectCalls += 1;
        return new Response(JSON.stringify({ error: "downstream" }), { status: 503, headers: { "content-type": "application/json" } });
      }
      throw new Error(`unexpected upstream url: ${url}`);
    });
    const result = await runLaunchBatch(query, RUN_A, LAUNCH_BATCH_A.slice(0, 1), upstream, EPOCH);
    expect(result.ingested).toBe(0);
    expect(subjectCalls).toBe(2);
  }, 60_000);
});

databaseDescribe("the launch batch's unmarked upstream response", () => {
  it("an unmarked 502 — no x-egress-response header at all — spends one work attempt", async () => {
    await truncateCatalogPool(pool);
    const pointsCalls = stubPointsResponse(502, new Headers({ "retry-after": "0", "x-egress-refusal": "unmarked" }));
    const result = await runLaunchBatch(query, RUN_A, LAUNCH_BATCH_A, upstream, EPOCH);
    expect(result).toMatchObject({ attempted: 1, failed: 1 });
    expect(pointsCalls()).toBe(1);
    const ledger = await pool.query<{ failures: unknown }>("SELECT failures FROM catalog_runs WHERE run_id = $1", [RUN_A]);
    expect(ledger.rows[0]?.failures).toHaveLength(1);
  }, 60_000);
});
