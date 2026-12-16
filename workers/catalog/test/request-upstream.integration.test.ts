/** The catalog HTTP boundary reads published points and cancels a live title search on disconnect. */
import pg from "pg";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { catalogRequest } from "./catalog-request";
import { deferred } from "./deferred";
import { unanswered } from "./fakes/unanswered-request";
import { stubUpstream } from "./integration-upstream-stubs";
import { databaseDescribe, directPoolConfig, planeDatabaseUrl, truncateCatalogPool } from "./integration-db";

// `src/index.ts` exports a `WorkerEntrypoint` which plain Node cannot load.
vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    constructor(readonly ctx: unknown, readonly env: unknown) {}
  },
}));

let pool: pg.Pool;

function post(path: string, payload: unknown, signal?: AbortSignal): Promise<Response> {
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal };
  return catalogRequest(path, init, { ENVIRONMENT: "test", DATABASE_URL: planeDatabaseUrl() });
}

beforeAll(async () => {
  pool = new pg.Pool(directPoolConfig(planeDatabaseUrl()));
  await truncateCatalogPool(pool);
}, 120_000);

afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => { await pool.end(); });

databaseDescribe("catalog request upstream access", () => {
  it("answers repeated points misses without fetching or creating a job", async () => {
    stubUpstream();
    const bangumi_id = "460400";
    const read = () => post("/catalog/points-by-bangumi-id", { bangumi_id });
    const responses = await Promise.all([read(), read()]);
    expect(fetch).not.toHaveBeenCalled();
    for (const response of responses) {
      expect(response.status).toBe(200);
      const body = await response.json<{ rows: unknown[]; synced_at: string }>();
      expect(body.rows).toEqual([]);
      expect(body.synced_at).toBeTypeOf("string");
      expect(body).not.toHaveProperty("partial");
    }
    const jobs = await pool.query("SELECT status FROM ingest_jobs WHERE work_id = $1", [bangumi_id]);
    expect(jobs.rows).toEqual([]);
  });

  it("aborts the resolve search with the caller's own reason", async () => {
    const arrival = deferred();
    const search = vi.fn((_input: unknown, init?: RequestInit) => {
      arrival.settle();
      return unanswered(init?.signal ?? AbortSignal.abort(new Error("missing signal")));
    });
    vi.stubGlobal("fetch", search);
    const caller = new AbortController();
    const reason = new Error("the edge gave up");
    const response = post("/catalog/resolve", { query: "取消された題名" }, caller.signal);
    await arrival.promise;
    caller.abort(reason);
    expect(search.mock.calls[0]?.[1]?.signal?.reason).toBe(reason);
    expect((await response).status).toBe(500);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
