/** The points endpoint must serve only published rows and never start an ingest. */
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { afterEach, describe, expect, it, vi } from "vitest";
import { catalogRouter, type CatalogContext } from "../src/router";
import { fakeCatalogPrisma, unreachableCatalogPrisma, withJoinedTransaction } from "./fakes/fake-catalog-prisma";
import { tracingExecutor, type PlanAnswers } from "./fakes/plan-inspection";
import { catalogRequest } from "./catalog-request";
import { stubEgressSigningKey } from "./egress-stub";

const handler = new OpenAPIHandler(catalogRouter);

async function call(bangumiId: string, context: CatalogContext): Promise<Response> {
  const request = new Request("https://catalog.test/catalog/points-by-bangumi-id", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ bangumi_id: bangumiId }),
  });
  const { response } = await handler.handle(request, { context });
  if (!response) throw new Error("expected OpenAPI handler response");
  return response;
}

/** A claim would succeed and both upstreams would answer, even on a first request. */
async function readPoints(answers: PlanAnswers = {}) {
  const trace: string[] = [];
  const executor = tracingExecutor({
    "insert ingest_jobs": [{ work_id: "3302", started_at: "2026-07-17T00:00:00.000Z" }],
    ...answers,
  }, trace);
  const prisma = withJoinedTransaction({ builder: fakeCatalogPrisma().builder, executor });
  const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 404 })));
  vi.stubGlobal("fetch", fetchImpl);
  const context = { prisma, fetchImpl, egressSigningKey: stubEgressSigningKey() };
  const response = await call("3302", context);
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(response.status).toBe(200);
  return { trace, body: await response.json<{ rows: { id: string }[]; partial?: boolean; synced_at: string }>() };
}

afterEach(() => { vi.unstubAllGlobals(); });

it("rejects GET /catalog/points-by-bangumi-id without resolving the ingest signing key", async () => {
  const get = vi.fn(() => Promise.resolve(stubEgressSigningKey()));
  const fetchImpl = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchImpl);
  const response = await catalogRequest("/catalog/points-by-bangumi-id", { method: "GET" }, {
    DATABASE_URL: "postgresql://fixture@db.test/catalog", INGEST_SIGNING_KEY: { get },
  });
  expect(response.status).toBe(404);
  expect(get).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
});

describe("points-by-bangumi-id on the OpenAPI wire", () => {
  it("rejects a nonnumeric id before SQL or upstream access", async () => {
    const response = await call("not-a-number", { prisma: unreachableCatalogPrisma() });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ defined: false, status: 400 });
  });

  it("returns an empty result on a first miss without fetching, claiming or queuing", async () => {
    const { trace, body } = await readPoints();
    expect(trace).toEqual(["select points", "select ingest_jobs"]);
    expect(body.rows).toEqual([]);
    expect(body.synced_at).toBeTypeOf("string");
    expect(body.partial).toBeUndefined();
  });

  it("never serves unpublished raw points on a miss", async () => {
    const raw = [{ id: "p1", name: "Bridge", geo: [34.8915, 135.8078] }];
    const { trace, body } = await readPoints({ "select raw_anitabi": [{ payload: raw }] });
    expect(trace).toEqual(["select points", "select ingest_jobs"]);
    expect(body.rows).toEqual([]);
    expect(body.partial).toBeUndefined();
  });

  it.each([
    { error_code: "not_found", running_live: false, cache_live: true, partial: undefined },
    { error_code: "ingest_error", running_live: false, cache_live: true, partial: true },
    { error_code: "no_coordinates", running_live: false, cache_live: true, partial: true },
    { error_code: null, running_live: true, cache_live: false, partial: true },
  ])("preserves the existing job state $error_code / running $running_live", async ({ partial, ...guard }) => {
    const { trace, body } = await readPoints({ "select ingest_jobs": [guard] });
    expect(trace).toEqual(["select points", "select ingest_jobs"]);
    expect(body.rows).toEqual([]);
    expect(body.partial).toBe(partial);
  });

  it("serves published rows and their timestamp in one read", async () => {
    const row = {
      id: "published-1", name: "宇治橋", name_cn: null, bangumi_id: "3302", episode: 1,
      time_seconds: 120, image: "published.jpg", latitude: 34.8915, longitude: 135.8078,
      title: "響け！ユーフォニアム", title_cn: null, cover_url: null, city: null,
      origin: null, origin_url: null, synced_at: "2026-07-17T00:00:00.000Z",
    };
    const { trace, body } = await readPoints({ "select points": [row] });
    expect(trace).toEqual(["select points"]);
    expect(body.rows.map((point) => point.id)).toEqual(["published-1"]);
    expect(body.synced_at).toBe(row.synced_at);
    expect(body.partial).toBeUndefined();
  });
});
