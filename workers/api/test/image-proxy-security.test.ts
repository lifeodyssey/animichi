/** The gateway accepts only inert catalog photos and preserves the docs security framing. */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { withoutImageOrigin } from "./doubles/docs-asset-doubles.ts";
import { noHitCache, withCacheDouble, type CacheApiDouble } from "./doubles/cache-api-double.ts";
import { edgeAppRequest } from "./doubles/edge-app-request.ts";
import { collectingCtx } from "./doubles/entry-env.ts";

const PATH = "/img/points/p1?plan=h360";
const PHOTO = { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=600" };
const INVALID = "The image origin returned an invalid response.";
const UNSUPPORTED = "The image origin returned an unsupported media type.";
const MISSING = "The requested image was not found.";

function securityHeaders(response: Response): void {
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("Content-Security-Policy"), "sandbox");
  assert.equal(response.headers.get("X-Upstream-Debug"), null);
  assert.equal(response.headers.get("Set-Cookie"), null);
}

function read(t: TestContext, answer: Response, cache: CacheApiDouble, init: RequestInit = {}) {
  const binding = t.mock.fn(() => Promise.resolve(answer));
  const run = () => edgeAppRequest(PATH, { CATALOG: { fetch: binding } }, init);
  return { binding: binding.mock, result: withCacheDouble(cache, () => withoutImageOrigin(t, run)) };
}

for (const [status, type, expected, code, message] of [
  [200, "image/svg+xml", 502, "image_upstream_error", UNSUPPORTED],
  [200, "text/html", 502, "image_upstream_error", UNSUPPORTED],
  [206, "image/jpeg", 502, "image_upstream_error", INVALID],
  [302, "image/jpeg", 502, "image_upstream_error", INVALID],
  [404, "text/html", 404, "image_not_found", MISSING],
  [410, "image/png", 404, "image_not_found", MISSING],
  [500, "text/html", 502, "image_upstream_error", INVALID],
] as const) {
  void test(`${String(status)} ${type} is cancelled and never cached or followed`, async (t) => {
    const cancel = t.mock.fn(() => undefined);
    const body = new ReadableStream<Uint8Array>({ cancel });
    const headers = { ...PHOTO, "Content-Type": type, Location: "https://other.invalid" };
    const put = t.mock.fn(() => Promise.resolve());
    const { binding, result } = read(t, new Response(body, { status, headers }), noHitCache(put));
    const response = await result;
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(response.headers.get("Location"), null);
    assert.match(response.headers.get("Content-Type") ?? "", /^application\/json\b/i);
    assert.deepEqual(await response.json(), { error: { code, message } });
    assert.equal(binding.callCount(), 1);
    assert.equal(cancel.mock.callCount(), 1);
    assert.equal(put.mock.callCount(), 0);
  });
}

void test("an empty success never becomes a cached photo", async (t) => {
  const put = t.mock.fn(() => Promise.resolve());
  const { result } = read(t, new Response(null, { headers: PHOTO }), noHitCache(put));
  assert.equal((await result).status, 502);
  assert.equal(put.mock.callCount(), 0);
});

void test("a valid raster keeps only allowlisted headers", async (t) => {
  const headers = {
    ...PHOTO, "Content-Type": "IMAGE/JPEG; charset=binary", ETag: '"abc123"',
    "Last-Modified": "Wed, 21 Oct 2015 07:28:00 GMT", "Content-Length": "10",
    "Content-Range": "bytes 0-9/10", "Set-Cookie": "session=evil", "X-Upstream-Debug": "leak",
  };
  const photo = new Response("jpeg-bytes", { headers });
  const response = await read(t, photo, noHitCache(() => Promise.resolve())).result;
  assert.equal(response.status, 200);
  securityHeaders(response);
  assert.equal(response.headers.get("Content-Type"), "image/jpeg");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(response.headers.get("ETag"), '"abc123"');
  assert.equal(response.headers.get("Last-Modified"), "Wed, 21 Oct 2015 07:28:00 GMT");
  assert.equal(response.headers.get("Content-Length"), "10");
  assert.equal(response.headers.get("Content-Range"), null);
  assert.equal(await response.text(), "jpeg-bytes");
});

for (const [status, requestHeaders, entity, bytes] of [
  [200, {}, {}, "jpeg-bytes"],
  [206, { Range: "bytes=0-4" }, { "Content-Range": "bytes 0-4/10", "Content-Length": "5" }, "jpeg-"],
] as const) {
  void test(`a ${String(status)} hit is re-framed without a catalog call`, async (t) => {
    const headers = { ...PHOTO, ...entity, "X-Upstream-Debug": "leak" };
    const hit = new Response(bytes, { status, headers });
    const match = t.mock.fn((_key: Request) => Promise.resolve(hit));
    const cache = { match, put: () => Promise.resolve() };
    const { binding, result } = read(t, new Response(null), cache, { headers: requestHeaders });
    const response = await result;
    assert.equal(response.status, status);
    assert.equal(binding.callCount(), 0);
    securityHeaders(response);
    assert.equal(match.mock.calls[0]?.arguments[0].headers.get("Range"), new Headers(requestHeaders).get("Range"));
    for (const [key, value] of Object.entries(entity)) assert.equal(response.headers.get(key), value);
    assert.equal(await response.text(), bytes);
  });
}

for (const [status, type, policy] of [
  [200, "image/svg+xml", "public"], [200, "", "public"], [500, "image/jpeg", "public"], [200, "image/png", "no-store"],
] as const) {
  void test(`unfit hit ${String(status)} ${type} ${policy} is replaced by a fresh photo`, async (t) => {
    const headers = { "Cache-Control": policy, "Content-Type": type };
    const hit = new Response(new Uint8Array([1]), { status, headers });
    const put = t.mock.fn(() => Promise.resolve());
    const cache = { match: () => Promise.resolve(hit), put };
    const { binding, result } = read(t, new Response("jpeg-bytes", { headers: PHOTO }), cache);
    const response = await result;
    assert.equal(response.status, 200);
    securityHeaders(response);
    assert.equal(binding.callCount(), 1);
    assert.equal(await response.text(), "jpeg-bytes");
    assert.equal(put.mock.callCount(), 1);
  });
}

void test("a binding timeout becomes a static 502", async (t) => {
  const fetch = t.mock.fn((_request: Request) => Promise.reject(new DOMException("timeout", "TimeoutError")));
  const put = t.mock.fn(() => Promise.resolve());
  const response = await withCacheDouble(noHitCache(put), () =>
    withoutImageOrigin(t, () => edgeAppRequest(PATH, { CATALOG: { fetch } })));
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(await response.json(), { error: { code: "image_upstream_error", message: INVALID } });
  assert.ok(fetch.mock.calls[0]?.arguments[0].signal instanceof AbortSignal);
  assert.equal(put.mock.callCount(), 0);
});

void test("a truncated response rejects the body and the cache write settles cleanly", async (t) => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.error(new Error("body failed after headers")); },
  });
  const fetch = () => Promise.resolve(new Response(stream, { headers: PHOTO }));
  const settled: Promise<unknown>[] = [];
  const cache = noHitCache(async (_key, value) => { await value.arrayBuffer(); });
  const response = await withCacheDouble(cache, () => withoutImageOrigin(t, () =>
    edgeAppRequest(PATH, { CATALOG: { fetch } }, {}, collectingCtx(settled))));
  assert.equal(response.status, 200);
  assert.equal(settled.length, 1);
  await Promise.all(settled);
  await assert.rejects(() => response.text(), /body failed after headers/);
});

void test("a pre-framing docs hit is re-framed with nosniff and CSP sandbox", async (t) => {
  const hit = new Response("png-bytes", { headers: { "Content-Type": "image/png", ETag: '"stale"' } });
  const cache = { match: () => Promise.resolve(hit), put: () => Promise.resolve() };
  const env = { DOCS_ASSETS: { get: () => Promise.resolve(null) } };
  const response = await withCacheDouble(cache, () => withoutImageOrigin(t, () =>
    edgeAppRequest("/img/docs/archive/a.png", env)));
  assert.equal(response.status, 200);
  securityHeaders(response);
  assert.equal(response.headers.get("ETag"), '"stale"');
});
