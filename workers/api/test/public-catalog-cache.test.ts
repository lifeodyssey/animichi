/**
 * SUT: `forwardPublicCatalog` edge caching over Cloudflare `caches.default`.
 * Public catalog GET responses with explicit public cache headers are cached
 * under a header-free GET key so per-user auth/cookies never leak; unsafe or
 * uncacheable responses bypass cache storage.
 *
 * test-type: unit
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { Env } from "../src/env.ts";
import { forwardPublicCatalog } from "../src/gateway/forward.ts";
import { collectingCtx } from "./doubles/entry-env.ts";
import { noHitCache, storingCache, withCacheDouble, type CacheApiDouble } from "./doubles/cache-api-double.ts";

const PUBLIC_CACHE = "public, max-age=300, s-maxage=3600";
const POPULAR_URL = "https://animichi.app/catalog/public/popular?limit=8";
const OVERVIEW_URL = "https://animichi.app/catalog/public/anime-overview/3302";

function catalogEnv(respond: () => Response): { env: Env; calls: () => number } {
  let count = 0;
  const env = {
    CATALOG: {
      fetch: () => {
        count += 1;
        return Promise.resolve(respond());
      },
    },
  } as unknown as Env;
  return { env, calls: () => count };
}

void test("caches a cacheable public catalog GET and serves the second request from caches.default", async () => {
  const settled: Promise<unknown>[] = [];
  const cache = storingCache();
  const { env, calls } = catalogEnv(() => Response.json({ bangumi: [] }, { headers: { "Cache-Control": PUBLIC_CACHE } }));
  const first = await withCacheDouble(cache, () => forwardPublicCatalog(env, new Request(POPULAR_URL), collectingCtx(settled)));
  await Promise.all(settled);
  const second = await withCacheDouble(cache, () => forwardPublicCatalog(env, new Request(POPULAR_URL), collectingCtx(settled)));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { bangumi: [] });
  assert.equal(calls(), 1);
});

void test("uses a header-free GET cache key so auth and cookie headers never leak or split cache entries", async () => {
  const keys: Request[] = [];
  const inner = storingCache();
  const spy: CacheApiDouble = {
    match: (key) => { keys.push(key); return inner.match(key); },
    put: (key, response) => { keys.push(key); return inner.put(key, response); },
  };
  const settled: Promise<unknown>[] = [];
  const { env, calls } = catalogEnv(() => Response.json({ id: "3302" }, { headers: { "Cache-Control": PUBLIC_CACHE } }));
  const authed = new Request(OVERVIEW_URL, { headers: { Authorization: "Bearer secret", Cookie: "sid=abc", "X-Anon-Id": "a1" } });
  const anon = new Request(OVERVIEW_URL, { headers: { Cookie: "sid=xyz" } });
  await withCacheDouble(spy, () => forwardPublicCatalog(env, authed, collectingCtx(settled)));
  await Promise.all(settled);
  await withCacheDouble(spy, () => forwardPublicCatalog(env, anon, collectingCtx(settled)));
  assert.equal(calls(), 1);
  assert.ok(keys.every((key) => key.method === "GET" && [...key.headers.keys()].length === 0));
});

const UNCACHEABLE_CASES: readonly { label: string; response: () => Response }[] = [
  { label: "private Cache-Control", response: () => Response.json({}, { headers: { "Cache-Control": "private, max-age=300" } }) },
  { label: "no-store Cache-Control", response: () => Response.json({}, { headers: { "Cache-Control": "no-store" } }) },
  { label: "no-cache Cache-Control", response: () => Response.json({}, { headers: { "Cache-Control": "public, no-cache" } }) },
  { label: "s-maxage=0", response: () => Response.json({}, { headers: { "Cache-Control": "public, max-age=300, s-maxage=0" } }) },
  { label: "missing Cache-Control", response: () => Response.json({}) },
  { label: "non-200 status", response: () => new Response("not found", { status: 404, headers: { "Cache-Control": PUBLIC_CACHE } }) },
  { label: "Set-Cookie header", response: () => Response.json({}, { headers: { "Cache-Control": PUBLIC_CACHE, "Set-Cookie": "a=b" } }) },
  { label: "Vary: Cookie", response: () => Response.json({}, { headers: { "Cache-Control": PUBLIC_CACHE, Vary: "Accept, Cookie" } }) },
  { label: "Vary: *", response: () => Response.json({}, { headers: { "Cache-Control": PUBLIC_CACHE, Vary: "*" } }) },
  { label: "Vary: Accept", response: () => Response.json({}, { headers: { "Cache-Control": PUBLIC_CACHE, Vary: "Accept" } }) },
  { label: "Vary: Accept-Encoding, Accept-Language", response: () => Response.json({}, { headers: { "Cache-Control": PUBLIC_CACHE, Vary: "Accept-Encoding, Accept-Language" } }) },
];

for (const { label, response } of UNCACHEABLE_CASES) {
  void test(`does not cache a public catalog response with ${label}`, async () => {
    let puts = 0;
    const settled: Promise<unknown>[] = [];
    const cache = noHitCache(() => { puts += 1; return Promise.resolve(); });
    const { env } = catalogEnv(response);
    await withCacheDouble(cache, () => forwardPublicCatalog(env, new Request(POPULAR_URL), collectingCtx(settled)));
    await Promise.all(settled);
    assert.equal(puts, 0);
  });
}

void test("caches a public catalog response when Vary names only Accept-Encoding", async () => {
  const settled: Promise<unknown>[] = [];
  const cache = storingCache();
  const { env, calls } = catalogEnv(() => Response.json({ ok: true }, { headers: { "Cache-Control": PUBLIC_CACHE, Vary: "Accept-Encoding" } }));
  await withCacheDouble(cache, () => forwardPublicCatalog(env, new Request(POPULAR_URL), collectingCtx(settled)));
  await Promise.all(settled);
  await withCacheDouble(cache, () => forwardPublicCatalog(env, new Request(POPULAR_URL), collectingCtx(settled)));
  assert.equal(calls(), 1);
});

for (const directive of ["no-cache", "no-store"]) {
  void test(`bypasses edge cache lookup and write when request sends Cache-Control: ${directive}`, async () => {
    const settled: Promise<unknown>[] = [];
    const cache = storingCache();
    let seq = 0;
    const { env, calls } = catalogEnv(() => Response.json({ seq: ++seq }, { headers: { "Cache-Control": PUBLIC_CACHE } }));
    await withCacheDouble(cache, () => forwardPublicCatalog(env, new Request(POPULAR_URL), collectingCtx(settled)));
    await Promise.all(settled);
    const fresh = await withCacheDouble(cache, () => forwardPublicCatalog(env, new Request(POPULAR_URL, { headers: { "Cache-Control": directive } }), collectingCtx(settled)));
    await Promise.all(settled);
    const cached = await withCacheDouble(cache, () => forwardPublicCatalog(env, new Request(POPULAR_URL), collectingCtx(settled)));
    assert.deepEqual(await fresh.json(), { seq: 2 });
    assert.deepEqual(await cached.json(), { seq: 1 });
    assert.equal(calls(), 2);
  });
}

void test("bypasses edge cache for staging /catalog/public/popular so Server-Timing probe stays fresh", async () => {
  const settled: Promise<unknown>[] = [];
  const cache = storingCache();
  let seq = 0;
  const { env, calls } = catalogEnv(() => Response.json({ seq: ++seq }, { headers: { "Cache-Control": PUBLIC_CACHE, "Server-Timing": `db-query;dur=${String(seq)}.0` } }));
  const stagingEnv = { ...env, APP_ENV: "staging" } as Env;
  const cold = await withCacheDouble(cache, () => forwardPublicCatalog(stagingEnv, new Request(POPULAR_URL), collectingCtx(settled)));
  await Promise.all(settled);
  const warm = await withCacheDouble(cache, () => forwardPublicCatalog(stagingEnv, new Request(POPULAR_URL), collectingCtx(settled)));
  assert.equal(calls(), 2);
  assert.equal(cold.headers.get("Server-Timing"), "db-query;dur=1.0");
  assert.equal(warm.headers.get("Server-Timing"), "db-query;dur=2.0");
});

void test("bypasses edge cache for HEAD requests", async () => {
  let matches = 0;
  let puts = 0;
  const cache: CacheApiDouble = {
    match: () => { matches += 1; return Promise.resolve(undefined); },
    put: () => { puts += 1; return Promise.resolve(); },
  };
  const { env, calls } = catalogEnv(() => Response.json({ bangumi: [] }, { headers: { "Cache-Control": PUBLIC_CACHE } }));
  const res = await withCacheDouble(cache, () => forwardPublicCatalog(env, new Request(POPULAR_URL, { method: "HEAD" })));
  assert.equal(res.status, 200);
  assert.equal(calls(), 1);
  assert.equal(matches, 0);
  assert.equal(puts, 0);
});

void test("serves origin response and logs warning when edge cache write fails", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "warn", (line: unknown) => { lines.push(String(line)); });
  const settled: Promise<unknown>[] = [];
  const cache = noHitCache(() => Promise.reject(new RangeError("cache down")));
  const { env } = catalogEnv(() => Response.json({ ok: true }, { headers: { "Cache-Control": PUBLIC_CACHE } }));
  const res = await withCacheDouble(cache, () => forwardPublicCatalog(env, new Request(POPULAR_URL), collectingCtx(settled)));
  await Promise.all(settled);
  assert.equal(res.status, 200);
  assert.deepEqual(lines.map((line) => JSON.parse(line) as unknown), [{ event: "edge_catalog_cache_write_failed", error: "RangeError" }]);
});
