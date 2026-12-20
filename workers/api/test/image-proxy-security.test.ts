/**
 * Security boundary of the Anitabi image proxy (`src/proxy/image-proxy.ts`):
 * manual redirects, strict raster Content-Type allowlist, explicit response
 * header allowlist with `nosniff` + `CSP: sandbox`, and static gateway error
 * envelopes with cancelled upstream bodies.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { withImageOrigin } from "./doubles/docs-asset-doubles.ts";
import { IMAGE_CACHE_CONTROL } from "../src/proxy/image-cache-control.ts";
import { IMAGE_ORIGIN_FETCH_TIMEOUT_MS } from "../src/proxy/image-proxy.ts";
import type { CacheApiDouble } from "./doubles/cache-api-double.ts";
import type { R2ObjectBucket } from "../src/proxy/private-r2-object.ts";

const IMAGE_CACHE_CONTROL_VALUE = IMAGE_CACHE_CONTROL;
const ORIGIN_FOR_CACHE = "http://localhost";
import { noHitCache, withCacheDouble } from "./doubles/cache-api-double.ts";
import { edgeAppRequest } from "./doubles/edge-app-request.ts";
import { collectingCtx } from "./doubles/entry-env.ts";

/** A ReadableStream that flips `cancelled` when a rejected response releases it. */
function trackableBody(text: string): { stream: ReadableStream<Uint8Array>; wasCancelled: () => boolean } {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode(text)); },
    cancel() { cancelled = true; },
  });
  return { stream, wasCancelled: () => cancelled };
}

void test("rejects 200 image/svg+xml upstream responses with 502, cancels body, and does not cache", async (t) => {
  const puts: string[] = [];
  const body = trackableBody("<svg><text>probe</text></svg>");
  const origin: typeof fetch = () => Promise.resolve(new Response(body.stream, {
    status: 200,
    headers: { "Content-Type": "image/svg+xml" },
  }));
  const response = await withCacheDouble(noHitCache((req) => { puts.push(req.url); return Promise.resolve(); }), () =>
    withImageOrigin(t, origin, () => edgeAppRequest("/img/probe.svg?plan=h360", {})));
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(await response.json(), {
    error: { code: "image_upstream_error", message: "The image origin returned an unsupported media type." },
  });
  assert.equal(body.wasCancelled(), true);
  assert.deepEqual(puts, []);
});

void test("returns static 404 JSON with nosniff instead of forwarding upstream 404 text/html", async (t) => {
  const body = trackableBody("<!doctype html><h1>upstream error</h1>");
  const origin: typeof fetch = () => Promise.resolve(new Response(body.stream, {
    status: 404,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  }));
  const response = await withCacheDouble(noHitCache(() => Promise.resolve()), () =>
    withImageOrigin(t, origin, () => edgeAppRequest("/img/missing.jpg?plan=h360", {})));
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.match(response.headers.get("Content-Type") ?? "", /^application\/json\b/i);
  assert.deepEqual(await response.json(), {
    error: { code: "image_not_found", message: "The requested image was not found." },
  });
  assert.equal(body.wasCancelled(), true);
});

void test("returns static 502 JSON with nosniff for upstream 500 text/html", async (t) => {
  const body = trackableBody("<html>500</html>");
  const origin: typeof fetch = () => Promise.resolve(new Response(body.stream, {
    status: 500,
    headers: { "Content-Type": "text/html" },
  }));
  const response = await withCacheDouble(noHitCache(() => Promise.resolve()), () =>
    withImageOrigin(t, origin, () => edgeAppRequest("/img/broken.jpg?plan=h360", {})));
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(await response.json(), {
    error: { code: "image_upstream_error", message: "The image origin returned an invalid response." },
  });
  assert.equal(body.wasCancelled(), true);
});

void test("passes redirect: manual and rejects 302 off-origin redirects with 502", async (t) => {
  const redirects: (string | undefined)[] = [];
  // The one scenario this case is: the origin answers exactly one fixed 302
  // at `manual` redirect policy, and nothing else is ever fetched — a stub
  // that branched to a live target would mask whether the redirect was
  // followed, where a fixed single response makes following impossible.
  const origin: typeof fetch = (_input, init) => {
    redirects.push(init?.redirect);
    return Promise.resolve(new Response(null, {
      status: 302,
      headers: { Location: "http://127.0.0.1:9999/redirect-target" },
    }));
  };
  const response = await withCacheDouble(noHitCache(() => Promise.resolve()), () =>
    withImageOrigin(t, origin, () => edgeAppRequest("/img/redirect.jpg?plan=h360", {})));
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(redirects, ["manual"]);
});

void test("serves valid raster images with nosniff, CSP sandbox, and allowlisted headers only", async (t) => {
  const origin: typeof fetch = () => Promise.resolve(new Response("jpeg-bytes", {
    status: 200,
    headers: {
      "Content-Type": "IMAGE/JPEG; charset=binary",
      ETag: '"abc123"',
      "Last-Modified": "Wed, 21 Oct 2015 07:28:00 GMT",
      "Content-Length": "10",
      "Content-Range": "bytes 0-9/10",
      "Set-Cookie": "session=evil",
      "X-Upstream-Debug": "leak",
    },
  }));
  const response = await withCacheDouble(noHitCache(() => Promise.resolve()), () =>
    withImageOrigin(t, origin, () => edgeAppRequest("/img/ok.jpg?plan=h360", {})));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "image/jpeg");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("Content-Security-Policy"), "sandbox");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(response.headers.get("ETag"), '"abc123"');
  assert.equal(response.headers.get("Last-Modified"), "Wed, 21 Oct 2015 07:28:00 GMT");
  assert.equal(response.headers.get("Content-Length"), "10");
  assert.equal(response.headers.get("Content-Range"), null);
  assert.equal(response.headers.get("Set-Cookie"), null);
  assert.equal(response.headers.get("X-Upstream-Debug"), null);
  assert.equal(await response.text(), "jpeg-bytes");
});

void test("a validated 206 range cache hit preserves Content-Range alongside security framing", async (t) => {
  let originCalls = 0;
  const origin: typeof fetch = () => {
    originCalls += 1;
    return Promise.resolve(new Response("jpeg-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } }));
  };
  const rangeHit = new Response("jpeg-", {
    status: 206,
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Range": "bytes 0-4/10",
      "Content-Length": "5",
      "X-Upstream-Debug": "leak",
    },
  });
  const cache: CacheApiDouble = { match: () => Promise.resolve(rangeHit), put: () => Promise.resolve() };
  const response = await withCacheDouble(cache, () =>
    withImageOrigin(t, origin, () =>
      edgeAppRequest("/img/warm-range.jpg?plan=h360", {}, { headers: { Range: "bytes=0-4" } })));
  assert.equal(response.status, 206);
  assert.equal(originCalls, 0);
  assert.equal(response.headers.get("Content-Type"), "image/jpeg");
  assert.equal(response.headers.get("Content-Range"), "bytes 0-4/10");
  assert.equal(response.headers.get("Content-Length"), "5");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("Content-Security-Policy"), "sandbox");
  assert.equal(response.headers.get("X-Upstream-Debug"), null);
  assert.equal(await response.text(), "jpeg-");
});

void test("a valid raster edge-cache hit is re-framed with today's security headers, spending no origin fetch", async (t) => {
  let originCalls = 0;
  const origin: typeof fetch = () => {
    originCalls += 1;
    return Promise.resolve(new Response("jpeg-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } }));
  };
  // A pre-deploy cache entry: raster, but written before the security framing
  // shipped — no nosniff, no CSP sandbox, and a debug header that must not leak.
  const staleEntry = new Response("jpeg-bytes", {
    status: 200,
    headers: { "Content-Type": "image/jpeg", "Cache-Control": IMAGE_CACHE_CONTROL_VALUE, "X-Upstream-Debug": "leak" },
  });
  const cache: CacheApiDouble = { match: () => Promise.resolve(staleEntry), put: () => Promise.resolve() };
  const response = await withCacheDouble(cache, () =>
    withImageOrigin(t, origin, () => edgeAppRequest("/img/warm-hit.jpg?plan=h360", {})));
  assert.equal(response.status, 200);
  assert.equal(originCalls, 0, "a fit cache hit costs no origin work at all");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("Content-Security-Policy"), "sandbox");
  assert.equal(response.headers.get("X-Upstream-Debug"), null);
  assert.equal(await response.text(), "jpeg-bytes");
});

void test("a pre-allowlist cache entry with a non-raster Content-Type is never served: the read refetches, revalidates and overwrites", async (t) => {
  let originCalls = 0;
  const puts: string[] = [];
  const origin: typeof fetch = () => {
    originCalls += 1;
    return Promise.resolve(new Response("jpeg-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } }));
  };
  // Written before the raster allowlist existed: serving it verbatim is how
  // deployed-before entries bypass the policy permanently.
  const legacyEntry = new Response("<svg><script>probe</script></svg>", {
    status: 200,
    headers: { "Content-Type": "image/svg+xml" },
  });
  const cache: CacheApiDouble = {
    match: () => Promise.resolve(legacyEntry),
    put: (key) => { puts.push(key.url); return Promise.resolve(); },
  };
  const response = await withCacheDouble(cache, () =>
    withImageOrigin(t, origin, () => edgeAppRequest("/img/legacy.svg?plan=h360", {})));
  assert.equal(response.status, 200);
  assert.equal(originCalls, 1, "the unfit entry fell through to the origin exactly once");
  assert.equal(response.headers.get("Content-Type"), "image/jpeg");
  assert.equal(response.headers.get("Content-Security-Policy"), "sandbox");
  assert.equal(await response.text(), "jpeg-bytes");
  assert.deepEqual(puts, [`${ORIGIN_FOR_CACHE}/img/legacy.svg?plan=h360`]);
});

void test("a cache entry with no Content-Type at all is never served and falls through to the origin", async (t) => {
  let originCalls = 0;
  const origin: typeof fetch = () => {
    originCalls += 1;
    return Promise.resolve(new Response("jpeg-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } }));
  };
  const bareEntry = new Response("mystery-bytes", { status: 200, headers: {} });
  const cache: CacheApiDouble = { match: () => Promise.resolve(bareEntry), put: () => Promise.resolve() };
  const response = await withCacheDouble(cache, () =>
    withImageOrigin(t, origin, () => edgeAppRequest("/img/bare.jpg?plan=h360", {})));
  assert.equal(response.status, 200);
  assert.equal(originCalls, 1);
  assert.equal(await response.text(), "jpeg-bytes");
});

void test("an upstream that never answers within the fetch budget — or any transport failure — is the static 502, not a hang", async (t) => {
  const signals: (AbortSignal | undefined | null)[] = [];
  const origin: typeof fetch = (_input, init) => {
    signals.push(init?.signal);
    return Promise.reject(new DOMException("The operation timed out.", "TimeoutError"));
  };
  const response = await withCacheDouble(noHitCache(() => Promise.resolve()), () =>
    withImageOrigin(t, origin, () => edgeAppRequest("/img/slow.jpg?plan=h360", {})));
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(await response.json(), {
    error: { code: "image_upstream_error", message: "The image origin returned an invalid response." },
  });
  // The fetch carries a bounded abort signal: a hung origin is cut off rather
  // than holding the invocation open. (The exact budget is a module constant,
  // asserted by name in this file's imports.)
  assert.ok(signals[0] instanceof AbortSignal);
  assert.equal(typeof IMAGE_ORIGIN_FETCH_TIMEOUT_MS, "number");
});

void test("a body that fails after headers streams a truncated response, and the cache write settles cleanly without unhandled rejection", async (t) => {
  // The streaming contract, exactly: the 200 is committed when headers pass
  // the allowlist, so a mid-stream failure reaches the caller as a truncation,
  // never as the static 502. What must NOT happen is worse: the cache PUT
  // consuming the errored clone rejects asynchronously, and an un-caught
  // rejection inside ctx.waitUntil is how a workerd invocation dies. This test
  // pins that the waitUntil promise settles as a RESOLUTION (cacheWrite owns
  // the catch), so the truncation is contained to this one response and the
  // errored bytes never become a cache entry.
  const erroredStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("partial-jpeg"));
      controller.error(new Error("body failed after headers"));
    },
  });
  const origin: typeof fetch = () => Promise.resolve(new Response(erroredStream, {
    status: 200,
    headers: { "Content-Type": "image/jpeg" },
  }));
  const settled: Promise<unknown>[] = [];
  const cache: CacheApiDouble = {
    match: () => Promise.resolve(undefined),
    // The honest double: consuming the errored clone rejects the write, as a
    // real Cache API does with a poisoned stream.
    put: async (_key, value) => { await value.arrayBuffer(); },
  };
  const response = await withCacheDouble(cache, () =>
    withImageOrigin(t, origin, () =>
      edgeAppRequest("/img/truncated.jpg?plan=h360", {}, {}, collectingCtx(settled))));
  assert.equal(response.status, 200, "headers committed before the body failed: no retroactive 502");
  assert.equal(settled.length, 1, "the cache write was scheduled off the response path");
  const outcome = await Promise.allSettled(settled);
  assert.equal(outcome[0]?.status, "fulfilled", "cacheWrite catches the errored-body rejection: no unhandled rejection reaches the invocation");
  // The caller's own read of the truncated stream is the failure it is.
  await assert.rejects(() => response.text(), /body failed after headers/);
});

void test("a pre-framing docs-asset cache hit is re-framed with nosniff and CSP sandbox", async () => {
  // Seat 2's one non-blocking suggestion: the shared shell re-frames its hits
  // the same way it frames fresh reads, so an entry written before the
  // security framing shipped is never served without it.
  const staleHit = new Response("png-bytes", {
    status: 200,
    headers: { "Content-Type": "image/png", "Cache-Control": "public", ETag: '"stale"' },
  });
  const cache: CacheApiDouble = { match: () => Promise.resolve(staleHit), put: () => Promise.resolve() };
  // The bucket is never consulted — the cache hit answers first — so the
  // narrowest honest double is one whose single read answers absence.
  const bucket: R2ObjectBucket = { get: () => Promise.resolve(null) };
  const { handleImageProxy } = await import("../src/proxy/image-proxy.ts");
  const response = await withCacheDouble(cache, async () =>
    handleImageProxy(
      new Request("http://localhost/img/docs/archive/a.png", { method: "GET" }),
      collectingCtx([]),
      bucket,
    ));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("Content-Security-Policy"), "sandbox");
  assert.equal(response.headers.get("ETag"), '"stale"');
});
