import assert from "node:assert/strict";
import { test } from "node:test";
import { entrySeam, HUMAN } from "./doubles/entry-seam.ts";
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

void test("rate-limits POST /v1/turnstile/verify via coarse RATE_LIMITER keyed by client IP", async (t) => {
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
  assert.deepEqual(seam.log, ["coarse ip:203.0.113.42"]);
});
