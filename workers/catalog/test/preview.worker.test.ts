import { describe, expect, it } from "vitest";
import { previewForWork } from "../src/adapters/inbound/http/preview";
import { lenientEgressFetch, stubEgressSigningKey } from "./egress-stub";
import { upstreamUnavailable } from "../src/adapters/inbound/http/errors";
import { mockFetchSequence } from "./mock-fetch-sequence";
import { deferred } from "./deferred";
import { unanswered } from "./fakes/unanswered-request";
import type { FetchLike, SourceConfig } from "../src/ingest/sources";

/**
 * Unit tests for the fast Anitabi L1 preview mapping (adapters/inbound/http/preview.ts).
 *
 * Covers the whole `/lite` mapping chain — the point mapping, the position
 * reading, the image and text fields — through `previewForWork`, the preview
 * points-by-bangumi-id serves for an unpublished work. The real fetch chain runs
 * against canned anitabi-lite bodies, so the field mapping is exercised (not
 * just the empty-preview paths). A point with no usable position is left out.
 *
 * A caller that cancels during the upstream call gets its own reason back,
 * never the upstream-unavailable error an outage gets.
 */

/** The preview's upstream knobs: the canned fetch behind the egress stand-in, and a fresh signing key. */
function egressCall(fetch: FetchLike): SourceConfig {
  return { fetchImpl: lenientEgressFetch(fetch), egressSigningKey: stubEgressSigningKey() };
}

/** An upstream that never answers: its call ends only when the request's signal aborts, with that reason, as `fetch` does. */
function unansweredUpstream() {
  const arrival = deferred();
  const fetch: FetchLike = (_url, init) => {
    arrival.settle();
    return unanswered(init?.signal ?? AbortSignal.abort(new Error("the upstream call carried no signal")));
  };
  return { fetch, called: arrival.promise };
}

/** A real Anitabi `/lite` point body, official geo[] schema. */
const LITE_POINTS = [
  {
    id: "p1",
    name: "宇治橋",
    geo: [34.8915, 135.8078],
    image: "/lite/p1.jpg",
    ep: 1,
    s: 12,
    origin: "バンダイチャンネル",
    originURL: "https://www.b-ch.com/ttl/index.php?ttl_c=1",
  },
  {
    id: "p2",
    name: "平等院",
    geo: ["34.8898", "135.8071"],
    image: "https://cdn.example/lite/p2.jpg",
  },
];

/** {@link LITE_POINTS} on the point contract for work 10380: p1's relative image gains the image
 * host and its origin text is kept; p2's absolute image and string geo come through as values. */
const MAPPED_LITE_POINTS = [
  {
    id: "p1",
    name: "宇治橋",
    bangumi_id: "10380",
    screenshot_url: "https://image.anitabi.cn/lite/p1.jpg",
    latitude: 34.8915,
    longitude: 135.8078,
    episode: 1,
    time_seconds: 12,
    origin: "バンダイチャンネル",
    origin_url: "https://www.b-ch.com/ttl/index.php?ttl_c=1",
  },
  {
    id: "p2",
    name: "平等院",
    bangumi_id: "10380",
    screenshot_url: "https://cdn.example/lite/p2.jpg",
    latitude: 34.8898,
    longitude: 135.8071,
  },
];

describe("previewForWork (adapters/inbound/http/preview.ts)", () => {
  it("maps every lite point of the work onto the point contract", async () => {
    const { fetch } = mockFetchSequence([{ status: 200, body: { pointsLength: 2, litePoints: LITE_POINTS } }]);
    const preview = await previewForWork("10380", egressCall(fetch));
    expect(preview).toEqual({ bangumiId: "10380", points: MAPPED_LITE_POINTS });
  });

  it("treats an Anitabi 404 as an empty preview, not an outage", async () => {
    const { fetch } = mockFetchSequence([{ status: 404, body: null }]);
    const preview = await previewForWork("10380", egressCall(fetch));
    expect(preview).toEqual({ bangumiId: "10380", points: [] });
  });

  it("maps an Anitabi outage to a typed retryable upstream error", async () => {
    const { fetch } = mockFetchSequence([{ status: 503, body: null }]);
    await expect(previewForWork("10380", egressCall(fetch))).rejects.toEqual(
      upstreamUnavailable("anitabi", expect.anything() as unknown),
    );
  });

  it("rounds fractional episode/timing values with truncation", async () => {
    const { fetch } = mockFetchSequence([
      {
        status: 200,
        body: {
          pointsLength: 1,
          litePoints: [{ id: "p4", name: "trunc", geo: [1.1, 2.2], ep: 3.9, s: 7.7 }],
        },
      },
    ]);

    const preview = await previewForWork("10380", egressCall(fetch));

    expect(preview.points[0]).toMatchObject({ episode: 3, time_seconds: 7 });
  });
});

describe("previewForWork with points the upstream gave no position (adapters/inbound/http/preview.ts)", () => {
  it("leaves out a point whose geo is not a usable position, and keeps the rest in order", async () => {
    const { fetch } = mockFetchSequence([
      {
        status: 200,
        body: {
          pointsLength: 5,
          litePoints: [
            { id: "p3", name: "bad", geo: "not-an-array" },
            LITE_POINTS[0],
            { id: "p5", name: "off the globe", geo: [91, 135.8] },
            { id: "p9", name: "zero-filled", geo: [0, 0] },
            LITE_POINTS[1],
          ],
        },
      },
    ]);

    const preview = await previewForWork("10380", egressCall(fetch));

    expect(preview).toEqual({ bangumiId: "10380", points: MAPPED_LITE_POINTS });
  });

  it("keeps a point on the equator or the prime meridian: one degree of 0 is a place", async () => {
    const { fetch } = mockFetchSequence([
      { status: 200, body: { pointsLength: 2, litePoints: [{ id: "p6", name: "equator", geo: [0, 135.8] }, { id: "p7", name: "meridian", geo: [34.8, 0] }] } },
    ]);

    const preview = await previewForWork("10380", egressCall(fetch));

    expect(preview.points).toMatchObject([{ id: "p6", latitude: 0, longitude: 135.8 }, { id: "p7", latitude: 34.8, longitude: 0 }]);
  });

  it("previews nothing when no point has a usable position", async () => {
    const { fetch } = mockFetchSequence([
      { status: 200, body: { pointsLength: 3, litePoints: [{ id: "p7", name: "no geo" }, { id: "p8", name: "blank", geo: ["", ""] }, { id: "p9", name: "zero-filled", geo: [0, 0] }] } },
    ]);

    const preview = await previewForWork("10380", egressCall(fetch));

    expect(preview).toEqual({ bangumiId: "10380", points: [] });
  });
});

describe("a caller's cancel through the preview (adapters/inbound/http/preview.ts)", () => {
  it("previewForWork rejects with the caller's own reason when the caller cancels the Anitabi fetch", async () => {
    const caller = new AbortController();
    const reason = new Error("the edge gave up");
    const upstream = unansweredUpstream();
    const preview = previewForWork("10380", { ...egressCall(upstream.fetch), signal: caller.signal });
    await upstream.called;
    caller.abort(reason);
    await expect(preview).rejects.toBe(reason);
    await expect(preview).rejects.not.toEqual(upstreamUnavailable("anitabi", expect.anything() as unknown));
  });
});
