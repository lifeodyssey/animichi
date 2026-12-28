import { env } from "cloudflare:workers";
import { abortTimeoutsOnFakeClock } from "./fakes/abort-timeout";
import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { serveImage, type ImageFetchLike } from "../src/media/img";
import { makeCountingImageFetch, makeImageBucketStub, makeMediaQuery, stubOrigin } from "./media-doubles";
import { photos, relay, signingKey, expectPlaceholder, imageKey, flyUrl } from "./media-fixtures";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("two independently loaded servers handle 20 cold reads on one Miniflare bucket with one pull", async () => {
  vi.resetModules();
  await import("../src/db/prisma");
  const second = (await import("../src/media/img")).serveImage;
  expect(second).not.toBe(serveImage);
  const { MEDIA_BUCKET: bucket } = env as unknown as { MEDIA_BUCKET: R2Bucket };
  const origin = makeCountingImageFetch(200, photos.png);
  const request = (server: typeof serveImage, plan: "h160" | "h360", image = "/a.png") =>
    server({ ...makeMediaQuery(null, image), bucket, signingKey, ...origin }, "p/q", plan);
  const reads = Array.from({ length: 10 }, () => [request(serveImage, "h160"), request(second, "h160")]);
  const results = await Promise.all(reads.flat());
  expect(origin.calls()).toBe(1);
  for (const result of results) expect(new Uint8Array(await result.arrayBuffer())).toEqual(photos.png);
  expect(await bucket.head(imageKey("p/q", "/a.png"))).not.toBeNull();
  await request(second, "h160");
  expect(origin.calls()).toBe(1);
  await request(serveImage, "h360");
  await request(second, "h360");
  await request(second, "h160");
  expect(origin.calls()).toBe(2);
  await request(second, "h160", "/b.png");
  expect(origin.urls).toEqual([flyUrl("/a.png"), flyUrl("/a.png", "h360"), flyUrl("/b.png")]);
});

it("signs the complete pathname with the egress header names and no query", async () => {
  const fetchImpl = vi.fn<ImageFetchLike>(stubOrigin(200, "image/png"));
  const deps = { ...makeMediaQuery(null, "/a/b.jpg?token=secret"), ...makeImageBucketStub(), signingKey, fetchImpl };
  await serveImage(deps, "p", "h360");
  const [url, init] = fetchImpl.mock.calls[0] ?? [];
  expect(url).toBe("https://animichi-anitabi-egress.fly.dev/anitabi/thumb/h360/L2EvYi5qcGc");
  const timestamp = init?.headers?.["x-egress-timestamp"];
  expect(timestamp).toMatch(/^\d{10}$/);
  const mac = createHmac("sha256", signingKey).update(`${String(timestamp)}\n/anitabi/thumb/h360/L2EvYi5qcGc`).digest("hex");
  expect(init?.headers?.["x-egress-signature"]).toBe(mac);
  expect(init?.redirect).toBe("manual");
});

const key = imageKey("p", "/a.png");
const lease = `leases/${key}`;

function scenario() {
  const deps = { ...makeMediaQuery(null, "/a.png"), ...makeImageBucketStub(), signingKey };
  return { ...deps, ...makeCountingImageFetch(200, photos.png) };
}

it("rechecks the target after winning the lease, even on an initial miss", async () => {
  const deps = scenario();
  vi.spyOn(deps.bucket, "get").mockResolvedValueOnce(null);
  deps.store.set(key, { body: photos.webp.buffer, contentType: "image/webp" });
  const res = await serveImage(deps, "p", "h160");
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(photos.webp);
  expect(deps.calls()).toBe(0);
});

it("waits only a bounded time on a live lease, then takes over an expired lease by ETag", async () => {
  vi.useFakeTimers();
  const deps = scenario();
  const put = vi.spyOn(deps.bucket, "put");
  deps.store.set(lease, { body: photos.png.buffer, customMetadata: { expiresAtMs: String(Date.now() + 60_000) } });
  const waiting = serveImage(deps, "p", "h160");
  await vi.advanceTimersByTimeAsync(5_000);
  await expectPlaceholder(await waiting);
  expect(deps.calls()).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);
  await serveImage(deps, "p", "h160");
  expect(put).toHaveBeenCalledWith(lease, expect.anything(), expect.objectContaining({ onlyIf: { etagMatches: "seed" } }));
  expect(deps.calls()).toBe(1);
});

it("cannot commit or unlock after losing the lease during the pull", async () => {
  const deps = scenario();
  const fetchImpl = () => {
    deps.store.set(lease, { body: photos.png.buffer, etag: "successor" });
    return Promise.resolve(new Response(photos.png, { headers: relay }));
  };
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  expect(deps.store.get(lease)?.etag).toBe("successor");
  expect(deps.images()).toEqual([]);
  expect(deps.writes).toEqual([]);
});

it("recovers from a failed object write without recording a phantom image", async () => {
  const deps = scenario();
  const put = deps.bucket.put.bind(deps.bucket);
  const fail = vi.spyOn(deps.bucket, "put")
    .mockImplementationOnce(put)
    .mockRejectedValueOnce(new Error("write failed"))
    .mockImplementationOnce(put);
  await expectPlaceholder(await serveImage(deps, "p", "h160"));
  expect(deps.writes).toEqual([]);
  expect(fail.mock.calls.map(([path]) => path)).toEqual([lease, key, lease]);
  fail.mockRestore();
  const retry = await serveImage(deps, "p", "h160");
  expect(new Uint8Array(await retry.arrayBuffer())).toEqual(photos.png);
  expect(deps.calls()).toBe(2);
});

it("bounds even a waiter stuck on R2 headers and cancels a late body", async () => {
  vi.useFakeTimers();
  abortTimeoutsOnFakeClock();
  const deps = scenario();
  deps.store.set(lease, { body: photos.png.buffer, customMetadata: { expiresAtMs: String(Date.now() + 60_000) } });
  const cancel = vi.fn();
  const object = { body: new ReadableStream({ cancel }) } as unknown as R2ObjectBody;
  const late = new Promise<R2ObjectBody>((resolve) => setTimeout(() => { resolve(object); }, 10_000));
  vi.spyOn(deps.bucket, "get").mockResolvedValueOnce(null).mockReturnValueOnce(late);
  const completed = vi.fn();
  const response = serveImage(deps, "p", "h160");
  void response.then(completed);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(completed).toHaveBeenCalledTimes(1);
  await expectPlaceholder(await response);
  await vi.advanceTimersByTimeAsync(7_000);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(deps.calls()).toBe(0);
});

it("shares the marked 503 ceiling across points until the rolling hour has elapsed", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const deps = scenario();
  const fetchImpl = vi.fn<ImageFetchLike>(() => Promise.resolve(Response.json({
    refusedBy: "anitabi-egress", reason: "ceiling", detail: "unavailable",
  }, { status: 503, headers: { "x-egress-response": "refused-here", "x-egress-refusal": "ceiling" } })));
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "p", "h160"));
  vi.setSystemTime(Date.now() + 3_599_999);
  await expectPlaceholder(await serveImage({ ...deps, fetchImpl }, "other", "h360"));
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(deps.writes).toHaveLength(0);
  vi.setSystemTime(Date.now() + 1);
  const result = await serveImage(deps, "p", "h160");
  expect(new Uint8Array(await result.arrayBuffer())).toEqual(photos.png);
});
