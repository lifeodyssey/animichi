/** The agent's screenshot URL through the real gateway, catalog media service and both caches. */
import assert from "node:assert/strict";
import test from "node:test";
import { proxyScreenshots } from "@animichi/agent";
import { parseAnitabiImagePlan, withAnitabiImagePlan, type AnitabiImagePlan } from "@animichi/contract/anitabi-display";
import { serveImage } from "../../catalog/src/media/img.ts";
import { makeImageBucketStub, makeMediaQuery } from "../../catalog/test/media-doubles.ts";
import { flyUrl, relay, signingKey } from "../../catalog/test/media-fixtures.ts";
import { storingCache, withCacheDouble, type CacheApiDouble } from "./doubles/cache-api-double.ts";
import { unreachableOrigin } from "./doubles/docs-asset-doubles.ts";
import { edgeAppRequest } from "./doubles/edge-app-request.ts";

const ASSET = "/screenshot/bridge.jpg";
const POINT = {
  id: "bridge_A-7", name: "Bridge", bangumi_id: "42", latitude: 35, longitude: 139,
  screenshot_url: "screenshot/bridge.jpg",
};

// Complete 1 × 160 and 1 × 360 grayscale PNGs. Catalog checks the dimensions and CRCs.
const PHOTOS = {
  h160: Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAACgCAAAAADoPlkeAAAADUlEQVR4nGNgGAWUAAABQAABKFq81gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0)),
  h360: Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAFoCAAAAACz8s5zAAAAD0lEQVR4nGNgGAWjYPgAAALQAAFbrPJzAAAAAElFTkSuQmCC"), (c) => c.charCodeAt(0)),
};
const RELAY_BYTES = new Map([[flyUrl(ASSET, "h160"), PHOTOS.h160], [flyUrl(ASSET, "h360"), PHOTOS.h360]]);

function relayPhoto(pulls: string[], url: string) {
  pulls.push(url);
  const bytes = RELAY_BYTES.get(url);
  assert.ok(bytes);
  return Promise.resolve(new Response(bytes, { headers: relay }));
}

function catalogRead(request: Request, reads: string[]) {
  const url = new URL(request.url);
  reads.push(`${request.method} ${url.pathname}${url.search}`);
  const plan = parseAnitabiImagePlan(url.searchParams.get("plan"));
  assert.ok(plan);
  const id = url.pathname.split("/").at(-1);
  assert.equal(id, POINT.id);
  return { id, plan };
}

function catalogBinding() {
  const { bucket, images } = makeImageBucketStub();
  const { query } = makeMediaQuery(null, POINT.screenshot_url);
  const pulls: string[] = [];
  const reads: string[] = [];
  const fetchImpl = (url: string) => relayPhoto(pulls, url);
  const fetch = (request: Request) => {
    const { id, plan } = catalogRead(request, reads);
    return serveImage({ query, bucket, fetchImpl, signingKey, signal: request.signal }, id, plan);
  };
  return { fetch, pulls, reads, images };
}

type Catalog = ReturnType<typeof catalogBinding>;

async function readPhoto(catalog: Catalog, cache: CacheApiDouble, plan: AnitabiImagePlan) {
  const [row] = proxyScreenshots([POINT]);
  assert.ok(row);
  const path = withAnitabiImagePlan(row.screenshot_url, plan);
  const response = await withCacheDouble(cache, () => edgeAppRequest(path, { CATALOG: catalog }));
  assert.equal(response.status, 200, path);
  assert.equal(path, `/img/points/bridge_A-7?plan=${plan}`);
  assert.equal(response.headers.get("Content-Type"), "image/png");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), PHOTOS[plan]);
}

async function rejectRetiredPath(catalog: Catalog, cache: CacheApiDouble, plan: AnitabiImagePlan) {
  const retired = withAnitabiImagePlan(`/img${ASSET}`, plan);
  const refusal = await withCacheDouble(cache, () => edgeAppRequest(retired, { CATALOG: catalog }));
  assert.equal(refusal.status, 400);
  assert.deepEqual(catalog.reads, []);
}

async function verifyCaches(catalog: Catalog, cache: CacheApiDouble, order: readonly AnitabiImagePlan[]) {
  const reads = order.map((plan) => `GET /catalog/img/bridge_A-7?plan=${plan}`);
  for (const plan of order) await readPhoto(catalog, cache, plan);
  assert.deepEqual(catalog.reads, reads);
  assert.equal(catalog.images().length, 2);
  for (const plan of order) await readPhoto(catalog, cache, plan);
  assert.deepEqual(catalog.reads, reads, "warm edge entries require no catalog calls");
  const cold = storingCache();
  for (const plan of order) await readPhoto(catalog, cold, plan);
  assert.deepEqual(catalog.reads, [...reads, ...reads]);
  assert.deepEqual(catalog.pulls, order.map((plan) => flyUrl(ASSET, plan)), "R2 served both sizes without refetching");
}

for (const order of [["h160", "h360"], ["h360", "h160"]] as const) {
  void test(`bare screenshot keys serve real photos through edge and R2 in order ${order.join(", ")}`, async (t) => {
    const network = t.mock.method(globalThis, "fetch", unreachableOrigin);
    const catalog = catalogBinding();
    const cache = storingCache();
    await rejectRetiredPath(catalog, cache, order[0]);
    await verifyCaches(catalog, cache, order);
    assert.equal(network.mock.callCount(), 0);
  });
}
