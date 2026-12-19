import assert from "node:assert/strict";
import { test } from "node:test";
import { handleImageProxy } from "../src/proxy/image-proxy.ts";
import { withCacheDouble, type CacheApiDouble } from "./doubles/cache-api-double.ts";
import { entrySeam } from "./doubles/entry-seam.ts";
import { LIMITED } from "./doubles/entry-seam-limiters.ts";

const CTX = { waitUntil: () => undefined, passThroughOnException: () => undefined };
const REQ = () => new Request("https://api.animichi.test/img/2024/uji.jpg?plan=h160");

function fixedCache(matchResult?: Response): CacheApiDouble {
  return {
    match: () => Promise.resolve(matchResult),
    put: () => Promise.resolve(undefined),
  };
}

function stubFetch(t: test.TestContext, handler: typeof fetch): void {
  const origFetch = globalThis.fetch;
  globalThis.fetch = handler;
  t.after(() => { globalThis.fetch = origFetch; });
}

for (const status of [301, 302, 307, 308]) {
  void test(`rejects upstream ${String(status)} redirect with 502 JSON and passes redirect: manual`, async (t) => {
    let capturedRedirect: string | undefined;
    let capturedSignal: AbortSignal | null | undefined;
    stubFetch(t, (_input, init) => {
      capturedRedirect = init?.redirect;
      capturedSignal = init?.signal;
      return Promise.resolve(new Response(null, { status, headers: { Location: "https://internal.example/secret" } }));
    });
    const res = await withCacheDouble(fixedCache(undefined), () => handleImageProxy(REQ(), CTX));
    assert.equal(capturedRedirect, "manual");
    assert.ok(capturedSignal instanceof AbortSignal);
    assert.equal(res.status, 502);
    assert.equal((await res.json<{ error: { code: string } }>()).error.code, "image_upstream_redirect");
  });
}

const DISALLOWED_CONTENT_TYPES: readonly (readonly [label: string, headers: Record<string, string>])[] = [
  ["image/svg+xml", { "Content-Type": "image/svg+xml" }],
  ["text/html; charset=utf-8", { "Content-Type": "text/html; charset=utf-8" }],
  ["application/octet-stream", { "Content-Type": "application/octet-stream" }],
  ["missing", {}],
];

for (const [label, headers] of DISALLOWED_CONTENT_TYPES) {
  void test(`rejects disallowed upstream Content-Type (${label}) with 502 JSON`, async (t) => {
    stubFetch(t, () => Promise.resolve(new Response("<svg onload=alert(1)/>", { status: 200, headers })));
    const res = await withCacheDouble(fixedCache(undefined), () => handleImageProxy(REQ(), CTX));
    assert.equal(res.status, 502);
    assert.equal((await res.json<{ error: { code: string } }>()).error.code, "image_content_type_invalid");
  });
}

for (const [raw, normalized] of [
  ["image/jpeg", "image/jpeg"],
  ["image/png; charset=binary", "image/png"],
  ["IMAGE/WEBP", "image/webp"],
  ["image/avif", "image/avif"],
  ["image/gif", "image/gif"],
] as const) {
  void test(`allows raster Content-Type ${raw} and attaches nosniff + sandbox CSP`, async (t) => {
    stubFetch(t, () => Promise.resolve(new Response("img-bytes", { status: 200, headers: { "Content-Type": raw } })));
    const res = await withCacheDouble(fixedCache(undefined), () => handleImageProxy(REQ(), CTX));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Content-Type"), normalized);
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(res.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
  });
}

for (const status of [404, 500]) {
  void test(`returns generic 502 JSON on upstream ${String(status)} without leaking upstream body`, async (t) => {
    stubFetch(t, () =>
      Promise.resolve(new Response("<html>secret stack</html>", { status, headers: { "Content-Type": "text/html" } })));
    const res = await withCacheDouble(fixedCache(undefined), () => handleImageProxy(REQ(), CTX));
    const body = await res.text();
    assert.equal(res.status, 502);
    assert.match(res.headers.get("Content-Type") ?? "", /application\/json/);
    assert.equal(body.includes("secret stack"), false);
    assert.equal((JSON.parse(body) as { error: { code: string } }).error.code, "image_upstream_error");
  });
}

void test("returns 504 JSON when upstream fetch aborts with TimeoutError", async (t) => {
  stubFetch(t, () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError")));
  const res = await withCacheDouble(fixedCache(undefined), () => handleImageProxy(REQ(), CTX));
  assert.equal(res.status, 504);
  assert.equal((await res.json<{ error: { code: string } }>()).error.code, "image_upstream_timeout");
});

void test("attaches nosniff and sandbox CSP to legacy cached image responses", async () => {
  const legacyHit = new Response("cached-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } });
  const res = await withCacheDouble(fixedCache(legacyHit), () => handleImageProxy(REQ(), CTX));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "cached-bytes");
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
});

void test("treats cached response with disallowed Content-Type as a cache miss", async (t) => {
  const poisonedHit = new Response("<svg/>", { status: 200, headers: { "Content-Type": "image/svg+xml" } });
  stubFetch(t, () => Promise.resolve(new Response("fresh-jpeg", { status: 200, headers: { "Content-Type": "image/jpeg" } })));
  const res = await withCacheDouble(fixedCache(poisonedHit), () => handleImageProxy(REQ(), CTX));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "fresh-jpeg");
  assert.equal(res.headers.get("Content-Type"), "image/jpeg");
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
});

void test("rate-limits /img/* cache misses under img-scoped key and bypasses limiter on cache hits", async (t) => {
  const seam = entrySeam(t, LIMITED);
  const miss = await seam.send("GET", "/img/2024/uji.jpg?plan=h160", { "CF-Connecting-IP": "198.51.100.9" });
  assert.equal(miss.status, 429);
  assert.deepEqual(seam.log, ["coarse img:ip:198.51.100.9"]);

  const legacyHit = new Response("cached-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } });
  const hit = await withCacheDouble(fixedCache(legacyHit), () =>
    seam.send("GET", "/img/2024/uji.jpg?plan=h160", { "CF-Connecting-IP": "198.51.100.9" }));
  assert.equal(hit.status, 200);
  assert.equal(hit.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(hit.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
  assert.deepEqual(seam.log, ["coarse img:ip:198.51.100.9"]);
});
