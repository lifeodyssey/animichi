/** The public point-photo gate, exercised through the real Worker app. */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { withCacheDouble, storingCache, type CacheApiDouble } from "./doubles/cache-api-double.ts";
import { edgeAppRequest } from "./doubles/edge-app-request.ts";
import { unreachableOrigin } from "./doubles/docs-asset-doubles.ts";

const POINT = "/img/points/al3yeri-1_A";
const HEADERS = { Cookie: "sid=private", Authorization: "Bearer private", "X-User-Id": "injected" };
const PHOTO = { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=604800, s-maxage=2592000" };

function gateway(t: TestContext, cache: CacheApiDouble, answer = () => new Response("photo", { headers: PHOTO })) {
  const network = t.mock.method(globalThis, "fetch", unreachableOrigin);
  const catalog = t.mock.fn((_request: Request) => Promise.resolve(answer()));
  const meter = t.mock.fn(() => Promise.resolve({ success: true }));
  const env = { CATALOG: { fetch: catalog }, RATE_LIMITER: { limit: meter } };
  const send = (method: string, path: string) => withCacheDouble(cache, () => edgeAppRequest(path, env, { method, headers: HEADERS }));
  return { send, network: network.mock, catalog: catalog.mock, meter: meter.mock };
}

for (const [method, plan, body] of [["GET", "h160", "photo"], ["HEAD", "h360", ""]] as const) {
  void test(`${method} sends only the point ID and ${plan} to the catalog binding`, async (t) => {
    const gate = gateway(t, storingCache());
    const response = await gate.send(method, `${POINT}?plan=${plan}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), body);
    assert.equal(gate.network.callCount(), 0);
    assert.equal(gate.catalog.callCount(), 1);
    const request = gate.catalog.calls[0]?.arguments[0];
    assert.ok(request);
    assert.equal(request.url, `https://catalog.internal/catalog/img/al3yeri-1_A?plan=${plan}`);
    assert.equal(request.method, "GET");
    assert.equal(request.redirect, "manual");
    assert.deepEqual([...request.headers], []);
    assert.equal(gate.meter.callCount(), 1);
  });
}

const INVALID = [
  POINT, `${POINT}?plan=`, `${POINT}?plan=full`, `${POINT}?plan=h160&plan=h160`, `${POINT}?plan=h360&plan=h160`,
  `${POINT}?plan=h160&url=https://other.invalid`, `${POINT}?%70lan=h160`, `${POINT}?plan=%68%31%36%30`,
  "/img/points/?plan=h160", "/img/points/a/b?plan=h160", "/img/points/a%2Fb?plan=h160",
  "/img/points/a%252Fb?plan=h160", "/img/points/%252e%252e?plan=h160", "/img/points/%61?plan=h160",
  "/img/points/a..b?plan=h160", "/img/points/../secret?plan=h160", "/img/points/a.jpg?plan=h160",
  "/img/points/https://other.invalid?plan=h160", "/img/https%3A%2F%2Fother.invalid?plan=h160",
  "/img/Points/a?plan=h160", "/img/%70oints/a?plan=h160", "/img/points/a/?plan=h160",
  `/img/points/${"a".repeat(129)}?plan=h160`,
];
const PRIVATE = ["/catalog/img/a?plan=h160", "/catalog/admin/ingest", "/catalog/snapshot/rollback", "/catalog/public/img/a"];

async function assertNoWork(t: TestContext, method: string, path: string, status: number): Promise<void> {
  const match = t.mock.fn(() => Promise.resolve(new Response("old", { headers: PHOTO })));
  const put = t.mock.fn(() => Promise.resolve());
  const gate = gateway(t, { match, put });
  const response = await gate.send(method, path);
  assert.equal(response.status, status);
  assert.equal(match.mock.callCount(), 0);
  assert.equal(put.mock.callCount(), 0);
  assert.equal(gate.network.callCount(), 0);
  assert.equal(gate.catalog.callCount(), 0);
  assert.equal(gate.meter.callCount(), 0);
}

for (const method of ["GET", "HEAD"]) {
  for (const path of INVALID) {
    void test(`${method} ${path} fails before cache and quota`, (t) => assertNoWork(t, method, path, 400));
  }
  for (const path of PRIVATE) {
    void test(`${method} ${path} stays private`, (t) => assertNoWork(t, method, path, 404));
  }
}
void test("HEAD drops a validation error body", async (t) => {
  const gate = gateway(t, storingCache());
  const response = await gate.send("HEAD", POINT);
  assert.equal(response.status, 400);
  assert.equal(response.body, null);
});

void test("OPTIONS never reads an image", (t) => assertNoWork(t, "OPTIONS", `${POINT}?plan=h160`, 204));

void test("old URL entries cannot answer a valid read, HEAD shares GET and sizes stay separate", async (t) => {
  const cache = storingCache();
  const path = `${POINT}?plan=h160`;
  await cache.put(new Request(`http://localhost${path}`), new Response("old", { headers: PHOTO }));
  const put = t.mock.method(cache, "put");
  const gate = gateway(t, cache);
  const first = await gate.send("GET", path);
  assert.equal(await first.text(), "photo");
  assert.equal(first.headers.get("Cache-Control"), "public, max-age=300, s-maxage=300");
  const head = await gate.send("HEAD", path);
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(await (await gate.send("GET", `${POINT}?plan=h360`)).text(), "photo");
  assert.equal(gate.catalog.callCount(), 2);
  assert.equal(gate.meter.callCount(), 2);
  assert.equal(gate.network.callCount(), 0);
  assert.deepEqual(put.mock.calls.map(({ arguments: [key] }) => [key.method, key.url, [...key.headers]]), [
    ["GET", "http://localhost/.cache/v2/points/al3yeri-1_A?plan=h160", []],
    ["GET", "http://localhost/.cache/v2/points/al3yeri-1_A?plan=h360", []],
  ]);
});

for (const policy of ["no-store", "public, No-Store", "private", "no-cache"]) {
  void test(`a 200 ${policy} placeholder never warms the cache`, async (t) => {
    const cache = storingCache();
    const put = t.mock.method(cache, "put");
    const gate = gateway(t, cache, () => new Response("pixel", {
      headers: { "Content-Type": "image/png", "Cache-Control": policy },
    }));
    for (const [method, body] of [["GET", "pixel"], ["HEAD", ""]] as const) {
      const response = await gate.send(method, `${POINT}?plan=h360`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("Content-Type"), "image/png");
      assert.equal(await response.text(), body);
    }
    assert.equal(gate.catalog.callCount(), 2);
    assert.equal(gate.network.callCount(), 0);
    assert.equal(put.mock.callCount(), 0);
  });
}
