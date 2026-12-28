import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createServer, get, type Server } from "node:http";
import { before, after, beforeEach, describe, it } from "node:test";
import { startEgressServer } from "../src/start-egress-server.ts";
import type { AdmissionRequest, CeilingStore } from "../src/upstream-ceiling.ts";

// Exercise raw HTTP targets, including paths a fetch client would normalize before sending.
const KEY = crypto.randomBytes(48).toString("base64");
const NOW = 1_700_000_000;
const LITE = "/anitabi/lite/10380";
const POINTS = "/anitabi/points/2461";
const SHOT = "/shots/a.1/_-~";

function thumb(plan: string, asset = SHOT): string {
  return `/anitabi/thumb/${plan}/${Buffer.from(asset).toString("base64url")}`;
}

function signedHeaders(path: string): Record<string, string> {
  const signature = crypto.createHmac("sha256", KEY).update(`${String(NOW)}\n${path}`).digest("hex");
  return { "x-egress-timestamp": String(NOW), "x-egress-signature": signature };
}

function ask(port: number, path: string, signed: string | null = path): Promise<Response> {
  const headers = signed === null ? {} : signedHeaders(signed);
  return new Promise((resolve, reject) => {
    get({ host: "127.0.0.1", port, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      const received = new Headers();
      for (const [key, values] of Object.entries(res.headersDistinct)) {
        for (const value of values ?? []) received.append(key, value);
      }
      res.on("end", () => { resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 500, headers: received })); });
      res.on("error", reject);
    }).on("error", reject);
  });
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return `http://127.0.0.1:${String(address.port)}`;
}

function loopbackService() {
  const requests: string[] = [];
  const admissions: AdmissionRequest[] = [];
  let service: { server: Server; port: number };
  let store: CeilingStore;
  let redirect: string | undefined;
  const stub = createServer((req, res) => {
    if (redirect !== undefined) res.writeHead(302, { location: redirect });
    else if (req.url?.startsWith("/shots/")) res.writeHead(200, { "content-type": "image/jpeg" });
    else res.writeHead(200, { "content-type": "application/json" });
    res.end(req.url?.startsWith("/shots/") ? "shot" : '{"points":[{"id":"p1"}],"pointsLength":1}');
  });

  before(async () => {
    const loopback = await listen(stub);
    service = await startEgressServer({
      env: { INGEST_SIGNING_KEY: KEY, UPSTREAM_REQUEST_CEILING_PER_HOUR: "100" },
      port: 0,
      nowSeconds: () => NOW,
      upstreamFetch: (url, init) => {
        requests.push(url);
        assert.equal(init?.headers?.["user-agent"], "Animichi/1.0 (https://github.com/lifeodyssey/animichi)");
        assert.ok(init.signal instanceof AbortSignal);
        const { pathname, search } = new URL(url);
        return fetch(`${loopback}${pathname}${search}`, init);
      },
      ceilingStore: { admit: (request) => { admissions.push(request); return store.admit(request); } },
    });
  });
  beforeEach(() => {
    requests.length = 0;
    admissions.length = 0;
    redirect = undefined;
    store = { admit: () => Promise.resolve("admitted") };
  });
  after(() => { service.server.close(); stub.close(); });

  return {
    requests, admissions,
    ask: (target: string, signed: string | null = target) => ask(service.port, target, signed),
    redirectTo: (url: string) => { redirect = url; },
    useStore: (replacement: CeilingStore) => { store = replacement; },
  };
}

void describe("one signed request per operation", () => {
  const { requests, admissions, ask: request } = loopbackService();
  for (const [path, url, id] of [
    [POINTS, "https://api.anitabi.cn/bangumi/2461/points/detail?haveImage=true", "2461"],
    [LITE, "https://api.anitabi.cn/bangumi/10380/lite", "10380"],
  ] as const) {
    void it(`relays ${path} once and charges its work`, async () => {
      const answer = await request(path);
      assert.equal(answer.status, 200);
      assert.equal(answer.headers.get("x-egress-response"), "relayed-upstream");
      assert.deepEqual(await answer.json(), { points: [{ id: "p1" }], pointsLength: 1 });
      assert.deepEqual(requests, [url]);
      assert.deepEqual(admissions.map((a) => a.charge), [{ kind: "data", bangumiId: id }]);
    });
  }

  for (const plan of ["h160", "h360"]) {
    void it(`relays one ${plan} thumbnail`, async () => {
      const answer = await request(thumb(plan));
      assert.equal(answer.status, 200);
      assert.equal(answer.headers.get("x-egress-response"), "relayed-upstream");
      assert.equal(answer.headers.get("content-type"), "image/jpeg");
      assert.equal(await answer.text(), "shot");
      assert.deepEqual(requests, [`https://image.anitabi.cn${SHOT}?plan=${plan}`]);
      assert.deepEqual(admissions.map((a) => a.charge), [{ kind: "thumb" }]);
    });
  }
});

void describe("rejection before admission", () => {
  const { requests, admissions, ask: request } = loopbackService();
  void it("refuses missing signatures and changes to either signed segment before admission", async () => {
    const path = thumb("h160");
    for (const [target, signature] of [[LITE, null], [path, null], [thumb("h360"), path], [thumb("h160", "/x"), path]] as const) {
      const answer = await request(target, signature);
      assert.equal(answer.status, 401);
      assert.equal(answer.headers.get("x-egress-refusal"), "auth");
      assert.equal(answer.headers.get("x-egress-response"), "refused-here");
    }
    assert.deepEqual([requests, admissions], [[], []]);
  });

  void it("never charges or relays a noncanonical target or unsafe asset", async () => {
    const path = thumb("h160");
    for (const target of [`/x/..${path}`, `/x/%2e%2e${path}`, path.replace("/h160", "\\h160"), `${path}?`, `${path}?plan=h360`, `${path}#`]) {
      assert.equal((await request(target, path)).status, 404, target);
    }
    for (const asset of ["https://image.anitabi.cn/a", "//evil/a", "/user@evil", "/a:443", "/./x", "/a/../x", "/a\\b", "/%252f", "/x?", "/x#"]) {
      assert.equal((await request(thumb("h160", asset))).status, 404, asset);
    }
    assert.deepEqual([requests, admissions], [[], []]);
  });
});

void describe("refusals after authentication", () => {
  const { requests, admissions, ask: request, redirectTo, useStore } = loopbackService();
  for (const path of [LITE, thumb("h160")]) {
    void it(`charges each failed ${path} attempt without following a redirect`, async (t) => {
      const contacted: string[] = [];
      const second = createServer((req, res) => { contacted.push(req.url ?? ""); res.end(); });
      t.after(() => { second.close(); });
      redirectTo(await listen(second));
      for (const attempt of [1, 2]) {
        const answer = await request(path);
        assert.equal(answer.status, 504);
        assert.equal(answer.headers.get("x-egress-response"), "refused-here");
        assert.equal(answer.headers.get("x-egress-refusal"), "upstream-timeout");
        assert.equal(admissions.length, attempt);
        assert.equal(requests.length, attempt);
        assert.deepEqual(contacted, []);
      }
    });
  }

  void it("marks an exhausted thumbnail as unavailable without reaching the upstream", async () => {
    useStore({ admit: () => Promise.resolve("refused") });
    const answer = await request(thumb("h160"));
    assert.equal(answer.status, 503);
    assert.equal(answer.headers.get("x-egress-response"), "refused-here");
    assert.equal(answer.headers.get("x-egress-refusal"), "ceiling");
    assert.deepEqual(await answer.json(), { refusedBy: "anitabi-egress", reason: "ceiling", detail: "unavailable" });
    assert.deepEqual(requests, []);
  });

  void it("fails closed on store loss even for a valid signed thumbnail", async () => {
    useStore({ admit: () => Promise.reject(new Error("offline")) });
    const answer = await request(thumb("h360"));
    assert.equal(answer.headers.get("x-egress-refusal"), "ceiling");
    assert.match(await answer.text(), /ceiling-store-unavailable/);
    assert.deepEqual(requests, []);
  });
});
