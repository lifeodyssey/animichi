/**
 * Integration suite for the claim lifecycle at the Anitabi egress boundary
 * (r5 fix), end to end on disposable Postgres through the production
 * `catalogIngestBangumi` wiring:
 *
 *   - a denied admission at the boundary releases the claim back to `pending`
 *     with no negative cache, no failure fields and no egress request;
 *   - a subject failure consumes zero distinct slots — the reservation never
 *     runs — and the failure parks exactly as before;
 *   - a throwing reservation releases the claim the same way, then
 *     propagates.
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { catalogIngestBangumi } from "../src/ingest/ingest-bangumi";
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
let seams: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
}, 120_000);

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await seams.dispose();
});

/** The ingest_jobs row's shape for one work. */
async function jobRow(workId: string): Promise<{ status: string; error_code: string | null; negative_cached_until: string | null }> {
  const { rows } = await pool.query<{ status: string; error_code: string | null; negative_cached_until: string | null }>(
    "SELECT status, error_code, negative_cached_until FROM ingest_jobs WHERE work_id = $1",
    [workId],
  );
  return rows[0] ?? { status: "absent", error_code: null, negative_cached_until: null };
}

/** An admission closure that counts how often it ran. */
function countingAdmission(): { reserve: () => Promise<"admitted">; count: () => number } {
  let reservations = 0;
  const reserve = (): Promise<"admitted"> => {
    reservations += 1;
    return Promise.resolve("admitted");
  };
  return { reserve, count: () => reservations };
}

/** The Bangumi subject's 503 answer. */
function failingSubject(): Response {
  return new Response(JSON.stringify({ error: "upstream down" }), { status: 503, headers: { "content-type": "application/json" } });
}

/** The healthy upstream, counting subject and egress requests separately. */
function trackingUpstream(points: readonly unknown[] = []) {
  const requested: string[] = [];
  stubFetch((url) => {
    requested.push(url);
    if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work" });
    if (url.includes("/anitabi/points/")) return relayedResponse(points);
    throw new Error(`unexpected upstream url: ${url}`);
  });
  return requested;
}

databaseDescribe("the denied and throwing reservation at the Anitabi boundary", () => {
  it("a denied admission releases the claim to pending with no negative cache and no egress request", async () => {
    await truncateCatalogPool(pool);
    const requested = trackingUpstream();
    const ingest = catalogIngestBangumi(query, stubEgressSigningKey());
    const result = await ingest.ingest("3001", { reserveWork: () => Promise.resolve("denied") });

    expect(result).toEqual({ status: "in_progress" });
    // The subject fetch happened — it costs the ledger nothing — but no
    // points request ever left, and the row is drainable again immediately.
    expect(requested.filter((url) => url.includes("/anitabi/points/"))).toEqual([]);
    expect(requested.filter((url) => url.includes("/v0/subjects/"))).toHaveLength(1);
    const row = await jobRow("3001");
    expect(row.status).toBe("pending");
    expect(row.error_code).toBeNull();
    expect(row.negative_cached_until).toBeNull();
  }, 60_000);

});

databaseDescribe("the subject failure and the admitted path at the boundary", () => {
  it("a subject failure consumes zero distinct slots and parks exactly as before", async () => {
    await truncateCatalogPool(pool);
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) return failingSubject();
      throw new Error(`the egress must never be called: ${url}`);
    });
    const probe = countingAdmission();
    const ingest = catalogIngestBangumi(query, stubEgressSigningKey());
    // A Bangumi transport failure parks the work AND propagates as the
    // catalog's defined 502 — the pipeline's documented upstream contract.
    await expect(ingest.ingest("3002", { retry: { attempts: 1 }, reserveWork: probe.reserve })).rejects.toThrow(/unavailable/i);
    expect(probe.count()).toBe(0);
    expect((await listLedgerWorkIds(query, DAY)).size).toBe(0);
    const row = await jobRow("3002");
    expect(row.status).toBe("failed");
    expect(row.negative_cached_until).not.toBeNull();
  }, 60_000);

  it("a throwing reservation releases the claim to pending and propagates its error", async () => {
    await truncateCatalogPool(pool);
    trackingUpstream();
    const failure = new Error("ledger unreachable");
    const ingest = catalogIngestBangumi(query, stubEgressSigningKey());
    await expect(
      ingest.ingest("3003", { reserveWork: () => Promise.reject(failure) }),
    ).rejects.toBe(failure);

    const row = await jobRow("3003");
    expect(row.status).toBe("pending");
    expect(row.error_code).toBeNull();
    expect(row.negative_cached_until).toBeNull();
  }, 60_000);

  it("an admitted ingest completes through the pipeline and never releases", async () => {
    await truncateCatalogPool(pool);
    trackingUpstream([{ id: "pt-1", name: "gate", lat: 36.1, lng: 139.6, ep: 1, s: 30 }]);
    const ingest = catalogIngestBangumi(query, stubEgressSigningKey());
    const result = await ingest.ingest("3004", { reserveWork: () => Promise.resolve("admitted" as const) });

    expect(result.status).toBe("ingested");
    expect((await jobRow("3004")).status).toBe("done");
  }, 60_000);
});
