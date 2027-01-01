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
let pool: pg.Pool;
let query: CatalogPrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
}, 120_000);

afterAll(async () => {
  await seams.dispose();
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

databaseDescribe("the launch batch exactly-once claim", () => {
  it("two concurrent deliveries of one slot produce one batch of upstream calls between them", async () => {
    await truncateCatalogPool(pool);
    const counter = countUpstream();
    const [first, second] = await Promise.all([
      runLaunchBatch(query, RUN_A, LAUNCH_BATCH_A, upstream, EPOCH),
      runLaunchBatch(query, RUN_A, LAUNCH_BATCH_A, upstream, EPOCH),
    ]);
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
      expect(result).toEqual({ attempted: 0, ingested: 0, skipped: 0, failed: 0 });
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

databaseDescribe("the launch batch upstream retry policy", () => {
  it.each([
    ["relayed-upstream", "rate-limit", 429, 1],
    ["refused-here", "ceiling", 429, 1],
    ["refused-here", "auth", 401, 1],
    ["refused-here", "configuration", 503, 1],
    ["refused-here", "no-such-operation", 404, 1],
    ["refused-here", "method-not-allowed", 405, 1],
    ["", "unmarked", 502, 1],
    ["refused-here", "upstream-timeout", 504, 7],
  ] as const)("%s %s (HTTP %i) spends %i work attempts", async (marker, reason, status, expected) => {
    await truncateCatalogPool(pool);
    let pointsCalls = 0;
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Launch Work" });
      if (url.includes("/anitabi/points/")) {
        pointsCalls += 1;
        const headers = new Headers({ "retry-after": "0" });
        if (marker) headers.set("x-egress-response", marker);
        headers.set("x-egress-refusal", reason);
        return new Response(null, { status, headers });
      }
      throw new Error(`unexpected upstream url: ${url}`);
    });
    const result = await runLaunchBatch(query, RUN_A, LAUNCH_BATCH_A, upstream, EPOCH);
    expect(result).toMatchObject({ attempted: expected, failed: expected });
    expect(pointsCalls).toBe(expected);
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

databaseDescribe("the launch batch's subject-failure accounting", () => {
  it("persistent Bangumi 503s report seven failed works, a failed row, and zero ledger slots", async () => {
    await truncateCatalogPool(pool);
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) {
        return new Response(JSON.stringify({ error: "downstream" }), { status: 503, headers: { "content-type": "application/json" } });
      }
      throw new Error(`the egress must never be called: ${url}`);
    });
    // A subject failure never reaches the boundary: the ledger stays empty
    // while the batch's own accounting still records the attempt.
    let reservations = 0;
    const countingUpstream = {
      ...upstream,
      reserveWork: () => {
        reservations += 1;
        return Promise.resolve("admitted" as const);
      },
    };
    const result = await runLaunchBatch(query, RUN_A, LAUNCH_BATCH_A, countingUpstream, EPOCH);

    // One work attempted, failed — never the zeroed shape of a no-op slot,
    // which is what an unaccounted subject failure collapsed to before.
    expect(result).toEqual({ attempted: 7, ingested: 0, skipped: 0, failed: 7, claimed: true });
    const { rows } = await pool.query("SELECT status FROM catalog_runs WHERE run_id = $1", [RUN_A]);
    expect((rows as { status: string }[])[0]?.status).toBe("failed");
    expect(reservations).toBe(0);
    const { rows: ledger } = await pool.query<{ n: number }>(
      "SELECT coalesce((SELECT count(*) FROM jsonb_object_keys(published_versions)), 0)::int AS n FROM catalog_runs WHERE run_id = $1",
      ["distinct-" + DAY],
    );
    expect(ledger[0]?.n ?? 0).toBe(0);
  }, 60_000);
});
