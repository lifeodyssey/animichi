/**
 * The `media_read` structured observability contract (`src/media/telemetry.ts`
 * wired into `src/media/img.ts`): one single-line JSON record per valid logical
 * read, carrying the exact flags the sentinel collector queries, never an
 * identifier, and never emitted for the non-reads the contract excludes
 * (unknown points, disabled assets, missing images).
 */
import { afterEach, expect, it, vi } from "vitest";
import { serveImage, type ImgDeps } from "../src/media/img";
import { ISOLATE_COLD_START, mediaTelemetry } from "../src/media/telemetry";
import { makeImageBucketStub, makeMediaQuery, stubOrigin } from "./media-doubles";
import { expectPlaceholder, imageKey, photos, signingKey } from "./media-fixtures";
import { abortTimeoutsOnFakeClock } from "./fakes/abort-timeout";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

interface Harness {
  deps: ImgDeps & { images: () => string[]; store: Map<string, unknown> };
  lines: string[];
}

function harness(asset: Parameters<typeof makeMediaQuery>[0] = null, image: string | null = "/ok.jpg"): Harness {
  const lines: string[] = [];
  const coldStart = { seen: false };
  const telemetry = mediaTelemetry("production", (line) => { lines.push(line); }, coldStart);
  const media = { ...makeMediaQuery(asset, image), ...makeImageBucketStub() };
  return {
    lines,
    deps: { query: media.query, bucket: media.bucket, fetchImpl: stubOrigin(200, "image/png"), signingKey, telemetry,
      images: media.images, store: media.store },
  };
}

interface MediaRead {
  event: string;
  env: string;
  plan: string;
  hit: boolean;
  miss: boolean;
  coalesced: boolean;
  pull_started: boolean;
  refused: boolean;
  expected: boolean;
  placeholder: boolean;
  bad_body: boolean;
  cold_start: boolean;
}

function reads(lines: readonly string[]): MediaRead[] {
  return lines.map((line) => JSON.parse(line) as { event: string }).filter((r) => r.event === "media_read") as MediaRead[];
}

const key = imageKey("p", "/ok.jpg");

it("a cache hit reports hit without miss, pull or refusal, cold on the isolate's first read", async () => {
  const { deps, lines } = harness();
  await deps.bucket.put(key, photos.png.slice().buffer, { httpMetadata: { contentType: "image/png" } });
  const res = await serveImage(deps, "p", "h160");
  expect(res.status).toBe(200);
  expect(reads(lines)).toEqual([{
    event: "media_read", env: "production", plan: "h160",
    hit: true, miss: false, coalesced: false, pull_started: false,
    refused: false, expected: false, placeholder: false, bad_body: false, cold_start: true,
  }]);
});

it("the isolate's later reads are not cold starts", async () => {
  const { deps, lines } = harness();
  await deps.bucket.put(key, photos.png.slice().buffer, { httpMetadata: { contentType: "image/png" } });
  await serveImage(deps, "p", "h160");
  await serveImage(deps, "p", "h160");
  expect(reads(lines).map((read) => read.cold_start)).toEqual([true, false]);
});

it("a filled miss reports the pull and serves without a placeholder", async () => {
  const { deps, lines } = harness();
  const res = await serveImage(deps, "p", "h160");
  expect(res.headers.get("Cache-Control")).not.toBe("no-store");
  expect(reads(lines)).toEqual([expect.objectContaining({
    hit: false, miss: true, coalesced: false, pull_started: true,
    refused: false, expected: false, placeholder: false, bad_body: false,
  })]);
});

it("a waiter on another instance's lease reports coalesced with a miss and no pull", async () => {
  vi.useFakeTimers();
  abortTimeoutsOnFakeClock();
  const { deps, lines } = harness();
  await deps.bucket.put(`leases/${key}`, crypto.randomUUID(), { customMetadata: { expiresAtMs: String(Date.UTC(2126, 0, 1)) } });
  const waiting = serveImage(deps, "p", "h160");
  await vi.advanceTimersByTimeAsync(2_100);
  await expectPlaceholder(await waiting);
  expect(reads(lines)).toEqual([expect.objectContaining({
    hit: false, miss: true, coalesced: true, pull_started: false, placeholder: true,
  })]);
});

it.each([
  ["the thumb pool's exhaustion window", async (deps: Harness["deps"]) => {
    // A fixed future epoch, never a live wall clock: the suite freezes no
    // timers, so the ceiling window reads the same on every machine forever.
    await deps.bucket.put("limits/thumb", "x", { customMetadata: { expiresAtMs: String(Date.UTC(2126, 0, 1)) } });
  }],
  ["the known-gone negative cache", async (deps: Harness["deps"]) => {
    await deps.bucket.put(key.replace(/^v2/, "gone/v2").replace(/\/h160$/, ""), "gone", {
      customMetadata: { expiresAtMs: String(Date.UTC(2126, 0, 1)) },
    });
  }],
] as const)("a read paused by %s is an expected refusal with a placeholder", async (_name, seed) => {
  const { deps, lines } = harness();
  await seed(deps);
  await expectPlaceholder(await serveImage(deps, "p", "h160"));
  expect(reads(lines)).toEqual([expect.objectContaining({
    hit: false, miss: true, coalesced: false, pull_started: false,
    refused: true, expected: true, placeholder: true,
  })]);
});

it("a corrupted R2 object is a bad-body miss that still fills from the origin", async () => {
  const { deps, lines } = harness();
  await deps.bucket.put(key, new TextEncoder().encode("<svg/>").slice().buffer, { httpMetadata: { contentType: "image/png" } });
  const res = await serveImage(deps, "p", "h160");
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(photos.png);
  expect(reads(lines)).toEqual([expect.objectContaining({
    hit: false, miss: true, bad_body: true, pull_started: true, placeholder: false,
  })]);
});

it("a missing signing key is a placeholder read without a pull", async () => {
  const { deps, lines } = harness();
  await expectPlaceholder(await serveImage({ ...deps, signingKey: undefined }, "p", "h160"));
  expect(reads(lines)).toEqual([expect.objectContaining({
    hit: false, miss: true, pull_started: false, refused: false, placeholder: true,
  })]);
});

it.each([
  ["an unknown point", (h: Harness) => ({ ...h.deps, ...makeMediaQuery(null, null) })],
  ["a point without an image", (h: Harness) => ({ ...h.deps, ...makeMediaQuery({ r2_key: key, tombstoned: false }, null) })],
  ["an operator-disabled point", (h: Harness) => ({ ...h.deps, ...makeMediaQuery({ r2_key: key, tombstoned: true }, "/ok.jpg") })],
] as const)("emits nothing for %s", async (_name, disabled) => {
  const h = harness();
  const deps = disabled(h);
  await expectPlaceholder(await serveImage(deps, "p", "h160"));
  expect(reads(h.lines)).toEqual([]);
});

it("a throwing telemetry sink never corrupts the served image or the cache write", async () => {
  const media = { ...makeMediaQuery(null, "/ok.jpg"), ...makeImageBucketStub() };
  const telemetry = mediaTelemetry("production", () => { throw new Error("otlp dropped"); }, { seen: false });
  const res = await serveImage(
    { query: media.query, bucket: media.bucket, fetchImpl: stubOrigin(200, "image/png"), signingKey, telemetry },
    "p", "h160",
  );
  expect(res.status).toBe(200);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(photos.png);
  expect(media.images()).toHaveLength(1);
});

it("no emitted line carries the point id, work id, or image path", async () => {
  const lines: string[] = [];
  const telemetry = mediaTelemetry("staging", (line) => { lines.push(line); }, { seen: false });
  const media = { ...makeMediaQuery(null, "/secret/point-photo.jpg", "999999"), ...makeImageBucketStub() };
  await serveImage(
    { query: media.query, bucket: media.bucket, fetchImpl: stubOrigin(200, "image/png"), signingKey, telemetry },
    "pointsecret", "h360",
  );
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(line).not.toContain("pointsecret");
    expect(line).not.toContain("999999");
    expect(line).not.toContain("point-photo");
  }
});

it("telemetry off means no emission and no behavior change", async () => {
  const media = { ...makeMediaQuery(null, "/ok.jpg"), ...makeImageBucketStub() };
  const res = await serveImage(
    { query: media.query, bucket: media.bucket, fetchImpl: stubOrigin(200, "image/png"), signingKey },
    "p", "h160",
  );
  expect(res.status).toBe(200);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(photos.png);
});

it("the default sink is console.log and the default cold-start state is the live isolate's", () => {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    const telemetry = mediaTelemetry("production");
    expect(telemetry?.coldStart).toBe(ISOLATE_COLD_START);
    telemetry?.sink(JSON.stringify({ probe: true }));
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(mediaTelemetry(undefined)).toBeUndefined();
  } finally {
    logSpy.mockRestore();
  }
});
