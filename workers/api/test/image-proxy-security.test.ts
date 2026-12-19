/**
 * Security boundary of the Anitabi image proxy (`src/proxy/image-proxy.ts`):
 * manual redirects, strict raster Content-Type allowlist, explicit response
 * header allowlist with `nosniff` + `CSP: sandbox`, and static gateway error
 * envelopes with cancelled upstream bodies.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { withImageOrigin } from "./doubles/docs-asset-doubles.ts";
import { noHitCache, withCacheDouble } from "./doubles/cache-api-double.ts";
import { edgeAppRequest } from "./doubles/edge-app-request.ts";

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
  let targetHits = 0;
  const origin: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith("http://127.0.0.1")) {
      targetHits += 1;
      return Promise.resolve(new Response("secret", { status: 200, headers: { "Content-Type": "image/jpeg" } }));
    }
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
  assert.equal(targetHits, 0);
});

void test("serves valid raster images with nosniff, CSP sandbox, and allowlisted headers only", async (t) => {
  const origin: typeof fetch = () => Promise.resolve(new Response("jpeg-bytes", {
    status: 200,
    headers: {
      "Content-Type": "IMAGE/JPEG; charset=binary",
      ETag: '"abc123"',
      "Last-Modified": "Wed, 21 Oct 2015 07:28:00 GMT",
      "Content-Length": "10",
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
  assert.equal(response.headers.get("Set-Cookie"), null);
  assert.equal(response.headers.get("X-Upstream-Debug"), null);
  assert.equal(await response.text(), "jpeg-bytes");
});
