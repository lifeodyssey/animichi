import { ORPCError } from "@orpc/client";
import { QueryClient, dehydrate } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { createCatalogClient } from "../../../src/api/clients";
import { createCatalogUtils } from "../../../src/api/orpc";
import { buildBangumiJsonLd } from "../../../src/features/bangumi-directory/lib/seo";
import { emptyOverviewFixture, fullOverviewFixture } from "../../msw/anime-overview";
import { popularFixture } from "../../msw/popular";

const url = "https://visitor.invalid";
const input = { bangumi_id: fullOverviewFixture.bangumi_id };
const login = "<html>login private-marker</html>";
const missing = { defined: true, code: "WORK_NOT_FOUND", status: 404, message: login, data: input };
const unavailable = { code: "BAD_GATEWAY", status: 502, message: "Invalid catalog response" };
const header = vi.hoisted(() => vi.fn<() => string | undefined>());
vi.mock("@tanstack/react-start/server", () => ({ getRequestHeader: header }));
afterEach(() => {
  header.mockReset();
  vi.unstubAllGlobals();
});

function overview(fetch: (request: Request) => Promise<Response>) {
  const client = createCatalogClient({ url, fetch });
  const options = createCatalogUtils(client).animeOverview.queryOptions({ input });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { cache, load: () => cache.query({ ...options, staleTime: "static" }) };
}

function html(status: number) {
  return new Response(login, { status, headers: { "content-type": "text/html", location: "/login" } });
}

function followed() {
  return Object.defineProperty(Response.json(fullOverviewFixture), "redirected", { value: true });
}

const invalid = [
  ["302 login", () => html(302)],
  ["200 login", () => html(200)],
  ["403 login", () => html(403)],
  ["redirected JSON", followed],
  ["201 JSON", () => Response.json(fullOverviewFixture, { status: 201 })],
  ["missing type", () => new Response(new TextEncoder().encode(JSON.stringify(fullOverviewFixture)))],
  ["JSON prefix", () => Response.json(fullOverviewFixture, { headers: { "content-type": "application/jsonp" } })],
  ["attachment", () => Response.json(fullOverviewFixture, { headers: { "content-disposition": "attachment" } })],
  ["malformed JSON", () => new Response(login, { headers: { "content-type": "application/json" } })],
  ["invalid schema", () => Response.json({ ...fullOverviewFixture, circles: null })],
  ["wrong work", () => Response.json(emptyOverviewFixture("456"))],
  ["fake 404", () => Response.json({ ...missing, defined: false }, { status: 404 })],
  ["mismatched error", () => Response.json({ ...missing, data: { bangumi_id: login } }, { status: 404 })],
  ["wrong status", () => Response.json(missing, { status: 500 })],
  ["gateway 404", () => html(404)],
  ["transport exception", () => { throw new ORPCError("WORK_NOT_FOUND", missing); }],
  ["network failure", () => { throw new Error(login); }],
] as const;

it.each(invalid)("rejects %s before static caching, dehydration and JSON-LD", async (_, response) => {
  const fetch = () => Promise.resolve().then(response);
  vi.stubGlobal("fetch", fetch);
  const { cache, load } = overview(fetch);
  const result = load();
  await expect.soft(result).rejects.toBeInstanceOf(ORPCError);
  await expect.soft(result).rejects.toMatchObject({ ...unavailable, data: undefined });
  await expect.soft(result).rejects.not.toHaveProperty("cause");
  expect.soft(cache.getQueryCache().getAll().filter((query) => query.state.status === "success")).toHaveLength(0);
  expect.soft(dehydrate(cache).queries).toEqual([]);
  await expect(result.then((work) => buildBangumiJsonLd(work, "ja", url))).rejects.toMatchObject(unavailable);
});

it("keeps only the typed business 404 without the upstream message", async () => {
  const { cache, load } = overview(() => Promise.resolve(Response.json(missing, { status: 404 })));
  await expect(load()).rejects.toMatchObject({ ...missing, message: "No pilgrimage points for this work" });
  expect(dehydrate(cache).queries).toEqual([]);
});

it("retries after HTML and dehydrates the validated overview for SEO", async () => {
  const fetch = vi.fn<(request: Request) => Promise<Response>>().mockResolvedValueOnce(html(302)).mockResolvedValueOnce(
    Response.json({ ...fullOverviewFixture, extra: login }, { headers: { "content-type": "application/json; charset=utf-8" } }),
  );
  const { cache, load } = overview(fetch);
  await expect(load()).rejects.toMatchObject(unavailable);
  const work = await load();
  expect(work).toEqual(fullOverviewFixture);
  expect(dehydrate(cache).queries.map((query) => query.state.data)).toEqual([work]);
  expect(buildBangumiJsonLd(work, "ja", url)[0]).toMatchObject({ "@type": "CreativeWork", url: url + "/anime/123" });
});

it("accepts empty directories and rankings", async () => {
  const empty = emptyOverviewFixture(input.bangumi_id);
  await expect(overview(() => Promise.resolve(Response.json(empty))).load()).resolves.toEqual(empty);
  const client = createCatalogClient({ url, fetch: () => Promise.resolve(Response.json({ bangumi: [] })) });
  await expect(client.popular({ limit: 8 })).resolves.toEqual({ bangumi: [] });
});

it.each([html(200), Response.json({ bangumi: [null] }), Response.json(missing, { status: 404 })])(
  "refuses invalid popular results including overview-only errors",
  async (response) => {
    const client = createCatalogClient({ url, fetch: () => Promise.resolve(response) });
    await expect(client.popular({ limit: 8 })).rejects.toMatchObject(unavailable);
  },
);

it("uses only a fresh fixed public GET and the platform IP from the SSR context", async () => {
  const fetch = vi.fn((_request: Request) => Promise.resolve(Response.json(popularFixture)));
  vi.stubGlobal("__env__", { PUBLIC_EDGE: { fetch } });
  header.mockReturnValue("192.0.2.1");
  const client = createCatalogClient({ url, headers: { Cookie: login, "CF-Access-Client-Secret": login } });
  const headers = { Authorization: login, "Cf-Access-Jwt-Assertion": login, "CF-Connecting-IP": "fake" };
  await expect(client.popular({ limit: 50 }, { context: { headers } })).resolves.toEqual(popularFixture);
  expect(header).toHaveBeenCalledWith("CF-Connecting-IP");
  const request = fetch.mock.calls[0]?.[0];
  expect(request).toMatchObject({
    method: "GET", redirect: "manual", url: "https://public-edge.invalid/catalog/public/popular?limit=50",
  });
  expect(Object.fromEntries(request?.headers ?? [])).toEqual({ accept: "application/json", "cf-connecting-ip": "192.0.2.1" });
});

it("isolates overlapping SSR clients and never uses the visitor origin", async () => {
  const a = vi.fn((_request: Request) => Promise.resolve(Response.json(fullOverviewFixture)));
  const b = vi.fn((_request: Request) => Promise.resolve(Response.json(emptyOverviewFixture("456"))));
  vi.stubGlobal("__env__", { PUBLIC_EDGE: { fetch: a } });
  const first = createCatalogClient({ url });
  vi.stubGlobal("__env__", { PUBLIC_EDGE: { fetch: b } });
  const second = createCatalogClient({ url });
  await expect(Promise.all([first.animeOverview(input), second.animeOverview({ bangumi_id: "456" })]))
    .resolves.toEqual([fullOverviewFixture, emptyOverviewFixture("456")]);
  expect(a.mock.calls[0]?.[0].url).toBe("https://public-edge.invalid/catalog/public/anime-overview/123");
  expect(b.mock.calls[0]?.[0].url).toBe("https://public-edge.invalid/catalog/public/anime-overview/456");
});

it("keeps the injected SSR transport inside the same credential-free boundary", async () => {
  const fetch = vi.fn((_request: Request) => Promise.resolve(Response.json(fullOverviewFixture)));
  const client = createCatalogClient({ url, fetch, headers: { authorization: login } });
  await client.animeOverview(input);
  const request = fetch.mock.calls[0]?.[0];
  expect(request?.redirect).toBe("manual");
  expect(request?.url).toBe("https://public-edge.invalid/catalog/public/anime-overview/123");
  expect(Object.fromEntries(request?.headers ?? [])).toEqual({ accept: "application/json" });
});

it("does not resolve visitor credentials for public SSR", async () => {
  const headers = vi.fn(() => Promise.reject(new Error(login)));
  const client = createCatalogClient({ url, headers, fetch: () => Promise.resolve(Response.json(fullOverviewFixture)) });
  await expect(client.animeOverview(input)).resolves.toEqual(fullOverviewFixture);
  expect(headers).not.toHaveBeenCalled();
});

it.each(["/extra", "?secret=hidden"])("rejects a configured URL with %s before binding", async (suffix) => {
  const fetch = vi.fn();
  vi.stubGlobal("__env__", { PUBLIC_EDGE: { fetch } });
  const client = createCatalogClient({ url: url + suffix });
  await expect(client.popular({ limit: 8 })).rejects.toMatchObject(unavailable);
  expect(fetch).not.toHaveBeenCalled();
});

it("fails closed without PUBLIC_EDGE", async () => {
  const fetch = vi.fn(() => Promise.resolve(Response.json(fullOverviewFixture)));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("__env__", { APP_ENV: "production" });
  await expect(createCatalogClient({ url }).animeOverview(input)).rejects.toMatchObject(unavailable);
  expect(fetch).not.toHaveBeenCalled();
});

it("never binds arbitrary paths or query parameters", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("__env__", { PUBLIC_EDGE: { fetch } });
  const client = createCatalogClient({ url });
  await expect(client.animeOverview({ bangumi_id: "../popular" })).rejects.toMatchObject(unavailable);
  const extra = { limit: 8, token: login };
  await expect(client.popular(extra)).rejects.toMatchObject(unavailable);
  await expect(client.popular({ limit: 51 })).rejects.toMatchObject(unavailable);
  expect(fetch).not.toHaveBeenCalled();
});
