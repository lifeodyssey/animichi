import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { describe, expect, it, vi } from "vitest";
import { catalogRouter, type CatalogContext } from "../src/router";
import { fakeCatalogPrisma, unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";
import type { UpstreamUnavailableData } from "../src/adapters/inbound/http/errors";
import { stubEgressSigningKey } from "./egress-stub";

const handler = new OpenAPIHandler(catalogRouter);

async function call(body: unknown, context: CatalogContext): Promise<Response> {
  const { matched, response } = await handleRequest(body, context);
  expect(matched).toBe(true);
  if (!response) throw new Error("expected OpenAPI handler response");
  return response;
}

async function handleRequest(body: unknown, context: CatalogContext) {
  const request = new Request("https://catalog.test/catalog/points-by-bangumi-id", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return handler.handle(request, { context });
}

/** A context whose READ answers on the plane (#1631). The ingest's own claim
 * read finds no parked job, so the route's uncovered-work path runs end to
 * end. */
function context(responses: unknown[][], fetchImpl?: typeof fetch): CatalogContext {
  return { prisma: fakeCatalogPrisma(...responses), fetchImpl };
}

/**
 * A context for a work nobody has fetched, whose upstream answers the first-ten `/lite` body
 * (stamped as the egress service stamps a relayed answer) but cannot deliver the whole work:
 * the egress's own upstream timeout refuses it, so the answer is the preview.
 */
function liteContext(litePoints: unknown[]): CatalogContext {
  const body = JSON.stringify({ pointsLength: litePoints.length, litePoints });
  const refused = { "x-egress-response": "refused-here", "x-egress-refusal": "upstream-timeout" };
  const fetchImpl = vi.fn<typeof fetch>((input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/anitabi/lite/")) return Promise.resolve(new Response(body, { headers: { "x-egress-response": "relayed-upstream" } }));
    if (url.includes("/anitabi/points/")) return Promise.resolve(new Response("", { status: 429, headers: refused }));
    return Promise.resolve(Response.json({ id: 3302, name: "響け！ユーフォニアム" }));
  });
  // published read, guard read, the stored answer read, the claim's UPDATE, the park of the refused attempt.
  const claimed = [[], [], [], [{ work_id: "3302", started_at: "2026-12-09T00:00:00.000Z" }], [{ work_id: "3302" }]];
  return { prisma: fakeCatalogPrisma(...claimed), fetchImpl, egressSigningKey: stubEgressSigningKey() };
}

function unreachableContext(): CatalogContext {
  return { prisma: unreachableCatalogPrisma() };
}

describe("work-id contract on the OpenAPI wire", () => {
  it("rejects a nonnumeric work id before SQL or upstream access", async () => {
    const response = await call({ bangumi_id: "not-a-number" }, unreachableContext());
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ defined: false, status: 400 });
  });

  it("serializes UPSTREAM_UNAVAILABLE for a preview outage, after the whole-work attempt has failed and parked", async () => {
    const fetchImpl = (() => Promise.reject(new Error("anitabi down"))) as unknown as typeof fetch;
    // published read, guard read, the stored answer read, the claim's UPDATE, the park of the failed attempt.
    const claimed = [[], [], [], [{ work_id: "3302", started_at: "2026-12-09T00:00:00.000Z" }], [{ work_id: "3302" }]];
    const response = await call({ bangumi_id: "3302" }, context(claimed, fetchImpl));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      defined: true, code: "UPSTREAM_UNAVAILABLE", status: 502,
      message: "Upstream catalog source unavailable",
      data: { upstream: "anitabi" } satisfies UpstreamUnavailableData,
    });
  });
});

describe("a work-id preview with points the upstream gave no position", () => {
  const PLACED = { id: "p1", name: "宇治橋", geo: [34.8915, 135.8078], image: "https://cdn.example/p1.jpg" };
  const UNPLACED = { id: "p2", name: "平等院", image: "https://cdn.example/p2.jpg" };

  it("leaves the unplaced point out of the answer and keeps the placed one as it was", async () => {
    const response = await call({ bangumi_id: "3302" }, liteContext([UNPLACED, PLACED]));

    expect(response.status).toBe(200);
    const body = await response.json<{ rows: unknown[]; partial: boolean }>();
    expect(body.rows).toEqual([{
      id: "p1", name: "宇治橋", bangumi_id: "3302", screenshot_url: "https://cdn.example/p1.jpg",
      latitude: 34.8915, longitude: 135.8078,
    }]);
    expect(body.partial).toBe(true);
  });

  it("answers 200 with no rows and a sync in progress when no point has a position", async () => {
    const response = await call({ bangumi_id: "3302" }, liteContext([UNPLACED]));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ rows: [], partial: true });
  });
});
