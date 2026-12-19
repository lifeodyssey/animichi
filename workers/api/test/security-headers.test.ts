import assert from "node:assert/strict";
import { test } from "node:test";
import { entrySeam, HUMAN, SOLVED } from "./doubles/entry-seam.ts";
import { LIMITED } from "./doubles/entry-seam-limiters.ts";

const CASES: readonly (readonly [label: string, method: string, path: string, headers: Record<string, string>, status: number])[] = [
  ["healthz 200", "GET", "/healthz", {}, 200],
  ["unknown 404", "GET", "/does-not-exist", {}, 404],
  ["image proxy 200", "GET", "/img/2024/uji.jpg?plan=h160", { "CF-Connecting-IP": "198.51.100.5" }, 200],
  ["forwarded saved-routes 200", "GET", "/v1/users/saved-routes", HUMAN, 200],
];

for (const [label, method, path, headers, expectedStatus] of CASES) {
  void test(`sets X-Content-Type-Options and Referrer-Policy on ${label}`, async (t) => {
    const seam = entrySeam(t);
    const res = await seam.send(method, path, headers);
    assert.equal(res.status, expectedStatus);
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(res.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  });
}

void test("rate-limits POST /v1/turnstile/verify via coarse RATE_LIMITER under turnstile-scoped IP key", async (t) => {
  const seam = entrySeam(t, LIMITED);
  const res = await seam.send(
    "POST",
    "/v1/turnstile/verify",
    { "CF-Connecting-IP": "203.0.113.42", "Content-Type": "application/json" },
    JSON.stringify({ token: "solved-token" }),
  );
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.deepEqual(seam.log, ["coarse turnstile:ip:203.0.113.42"]);
});

void test("isolates /img/*, POST /v1/turnstile/verify, and public catalog coarse rate-limit buckets", async (t) => {
  const seam = entrySeam(t, { coarse: 1, durable: Number.POSITIVE_INFINITY });
  const ip = { "CF-Connecting-IP": "203.0.113.99" };
  assert.equal((await seam.send("GET", "/img/2024/uji.jpg?plan=h160", ip)).status, 200);
  assert.equal((await seam.send("GET", "/img/2024/uji.jpg?plan=h160", ip)).status, 429);
  assert.equal((await seam.send("GET", "/catalog/public/popular", ip)).status, 200);
  assert.equal((await seam.send("POST", "/v1/turnstile/verify", { ...ip, ...SOLVED })).status, 204);
});
