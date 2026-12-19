import assert from "node:assert/strict";
import { test } from "node:test";
import { handleImageProxy } from "../src/proxy/image-proxy.ts";
import { entrySeam } from "./doubles/entry-seam.ts";
import { LIMITED } from "./doubles/entry-seam-limiters.ts";

const CTX = { waitUntil: () => undefined, passThroughOnException: () => undefined };
const REQ = () => new Request("https://api.animichi.test/img/2024/uji.jpg?plan=h160");

function stubCache(matchResult?: Response): void {
  const cache = {
    match: () => Promise.resolve(matchResult),
    put: () => Promise.resolve(undefined),
  };
  Object.defineProperty(globalThis, "caches", { value: { default: cache }, configurable: true });
}

function restoreGlobals(t: test.TestContext, origFetch: typeof fetch, origCaches: PropertyDescriptor | undefined): void {
  t.after(() => {
    globalThis.fetch = origFetch;
    if (origCaches) Object.defineProperty(globalThis, "caches", origCaches);
  });
}

for (const status of [301, 302, 307, 308]) {
  void test(`rejects upstream ${String(status)} redirect with 502 JSON and passes redirect: manual`, async (t) => {
    const origFetch = globalThis.fetch;
    const origCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
    restoreGlobals(t, origFetch, origCaches);
    stubCache(undefined);
    let capturedRedirect: string | undefined;
    let capturedSignal: AbortSignal | null | undefined;
    globalThis.fetch = (_input, init) => {
      capturedRedirect = init?.redirect;
      capturedSignal = init?.signal;
      return Promise.resolve(new Response(null, { status, headers: { Location: "https://internal.example/secret" } }));
    };
    const res = await handleImageProxy(REQ(), CTX);
    assert.equal(capturedRedirect, "manual");
    assert.ok(capturedSignal instanceof AbortSignal);
    assert.equal(res.status, 502);
    assert.equal((await res.json<{ error: { code: string } }>()).error.code, "image_upstream_redirect");
  });
}

for (const contentType of ["image/svg+xml", "text/html; charset=utf-8", "application/octet-stream", ""]) {
  void test(`rejects disallowed upstream Content-Type (${contentType || "missing"}) with 502 JSON`, async (t) => {
    const origFetch = globalThis.fetch;
    const origCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
    restoreGlobals(t, origFetch, origCaches);
    stubCache(undefined);
    const headers: Record<string, string> = contentType ? { "Content-Type": contentType } : {};
    globalThis.fetch = () => Promise.resolve(new Response("<svg onload=alert(1)/>", { status: 200, headers }));
    const res = await handleImageProxy(REQ(), CTX);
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
    const origFetch = globalThis.fetch;
    const origCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
    restoreGlobals(t, origFetch, origCaches);
    stubCache(undefined);
    globalThis.fetch = () => Promise.resolve(new Response("img-bytes", { status: 200, headers: { "Content-Type": raw } }));
    const res = await handleImageProxy(REQ(), CTX);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Content-Type"), normalized);
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(res.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
  });
}

for (const status of [404, 500]) {
  void test(`returns generic 502 JSON on upstream ${String(status)} without leaking upstream body`, async (t) => {
    const origFetch = globalThis.fetch;
    const origCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
    restoreGlobals(t, origFetch, origCaches);
    stubCache(undefined);
    globalThis.fetch = () =>
      Promise.resolve(new Response("<html>secret stack</html>", { status, headers: { "Content-Type": "text/html" } }));
    const res = await handleImageProxy(REQ(), CTX);
    const body = await res.text();
    assert.equal(res.status, 502);
    assert.match(res.headers.get("Content-Type") ?? "", /application\/json/);
    assert.equal(body.includes("secret stack"), false);
    assert.equal((JSON.parse(body) as { error: { code: string } }).error.code, "image_upstream_error");
  });
}

void test("returns 504 JSON when upstream fetch aborts with TimeoutError", async (t) => {
  const origFetch = globalThis.fetch;
  const origCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
  restoreGlobals(t, origFetch, origCaches);
  stubCache(undefined);
  globalThis.fetch = () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError"));
  const res = await handleImageProxy(REQ(), CTX);
  assert.equal(res.status, 504);
  assert.equal((await res.json<{ error: { code: string } }>()).error.code, "image_upstream_timeout");
});

void test("rate-limits /img/* cache misses via RATE_LIMITER and bypasses limiter on cache hits", async (t) => {
  const seam = entrySeam(t, LIMITED);
  const miss = await seam.send("GET", "/img/2024/uji.jpg?plan=h160", { "CF-Connecting-IP": "198.51.100.9" });
  assert.equal(miss.status, 429);
  assert.deepEqual(seam.log, ["coarse ip:198.51.100.9"]);

  stubCache(new Response("cached-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } }));
  const hit = await seam.send("GET", "/img/2024/uji.jpg?plan=h160", { "CF-Connecting-IP": "198.51.100.9" });
  assert.equal(hit.status, 200);
  assert.deepEqual(seam.log, ["coarse ip:198.51.100.9"]);
});
