/**
 * SUT: `src/media/img.ts` and `src/media/r2.ts` negative-cache TTL and cold-fill
 * SQL round-trip budget.
 *
 * Guards two behaviors:
 * 1. `gone/<prefix>` tombstones carry a finite 24-hour `expiresAtMs` TTL, pause
 *    origin pulls while active, self-heal once expired (including legacy
 *    metadata-free tombstones), and refresh their expiry when a re-pull still
 *    returns 404/410.
 * 2. `enabledPoint` reads `points` and `media_assets` in one joined SELECT and
 *    `fill()` drops the redundant pre-pull `stillCurrent` recheck while keeping
 *    the post-pull `stillCurrent` guard against concurrent operator disable or
 *    source replacement.
 */
import { afterEach, expect, it, vi } from "vitest";
import { catalogClient, type CatalogPrisma } from "../src/db/prisma";
import { serveImage, type ImageFetchLike } from "../src/media/img";
import { NEGATIVE_CACHE_TTL_MS, pauseGone } from "../src/media/r2";
import { makeCountingImageFetch, makeImageBucketStub, makeMediaQuery, stubOrigin } from "./media-doubles";
import { expectPlaceholder, imageKey, photos, relay, signingKey } from "./media-fixtures";

const EXPECTED_NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000;
const BASE_NOW_MS = Date.UTC(2026, 11, 30, 0, 0, 0);
const POINT_KEY = imageKey("p", "/ok.jpg");
const GONE_KEY = POINT_KEY.replace(/^v2/, "gone/v2").replace(/\/h160$/, "");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface PointState {
  image: string | null;
  bangumi_id: string | null;
  tombstoned: boolean | null;
}

function makeCountingMediaQuery(state: PointState) {
  const kinds: string[] = [];
  const joins: number[] = [];
  const executor = {
    query: (plan: { ast: { kind: string; joins?: readonly unknown[] } }) => {
      kinds.push(plan.ast.kind);
      joins.push(plan.ast.joins?.length ?? 0);
      return Promise.resolve([state]);
    },
  };
  const query = { builder: catalogClient().sql, executor } as unknown as CatalogPrisma;
  return { query, kinds, joins };
}

it("exports NEGATIVE_CACHE_TTL_MS as 24 hours in milliseconds", () => {
  expect(NEGATIVE_CACHE_TTL_MS).toBe(EXPECTED_NEGATIVE_TTL_MS);
});

it("preserves a fresher active tombstone written concurrently", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BASE_NOW_MS);
  const { bucket, store } = makeImageBucketStub();
  const futureExpiry = String(BASE_NOW_MS + EXPECTED_NEGATIVE_TTL_MS * 2);
  await bucket.put(GONE_KEY, "concurrent-nonce", { customMetadata: { expiresAtMs: futureExpiry } });
  await pauseGone(bucket, { pointId: "p", plan: "h160", key: POINT_KEY, negativeKey: GONE_KEY });
  expect(store.get(GONE_KEY)?.customMetadata?.expiresAtMs).toBe(futureExpiry);
});

it("suppresses origin pulls inside 24h and self-heals once the 24h TTL expires", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BASE_NOW_MS);
  const deps = { ...makeMediaQuery(null, "/ok.jpg"), ...makeImageBucketStub(), signingKey };
  const gone = makeCountingImageFetch(404, new Uint8Array());

  await expectPlaceholder(await serveImage({ ...deps, ...gone }, "p", "h160"));
  expect(deps.store.get(GONE_KEY)?.customMetadata?.expiresAtMs).toBe(String(BASE_NOW_MS + EXPECTED_NEGATIVE_TTL_MS));

  vi.setSystemTime(BASE_NOW_MS + EXPECTED_NEGATIVE_TTL_MS - 1);
  await expectPlaceholder(await serveImage({ ...deps, ...gone }, "p", "h360"));
  expect(gone.calls()).toBe(1);

  vi.setSystemTime(BASE_NOW_MS + EXPECTED_NEGATIVE_TTL_MS);
  const healed = makeCountingImageFetch(200, photos.png);
  const res = await serveImage({ ...deps, ...healed }, "p", "h160");
  expect(res.status).toBe(200);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(photos.png);
  expect(healed.calls()).toBe(1);
});

it("refreshes an expired tombstone for another 24h when the re-pull still returns 404", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BASE_NOW_MS);
  const deps = { ...makeMediaQuery(null, "/ok.jpg"), ...makeImageBucketStub(), signingKey };
  const gone = makeCountingImageFetch(404, new Uint8Array());

  await expectPlaceholder(await serveImage({ ...deps, ...gone }, "p", "h160"));
  const secondPullAt = BASE_NOW_MS + EXPECTED_NEGATIVE_TTL_MS + 1_000;
  vi.setSystemTime(secondPullAt);
  await expectPlaceholder(await serveImage({ ...deps, ...gone }, "p", "h160"));
  expect(gone.calls()).toBe(2);
  expect(deps.store.get(GONE_KEY)?.customMetadata?.expiresAtMs).toBe(String(secondPullAt + EXPECTED_NEGATIVE_TTL_MS));

  vi.setSystemTime(secondPullAt + EXPECTED_NEGATIVE_TTL_MS - 1);
  await expectPlaceholder(await serveImage({ ...deps, ...gone }, "p", "h160"));
  expect(gone.calls()).toBe(2);
});

it("treats a legacy tombstone without expiresAtMs as expired and heals immediately", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BASE_NOW_MS);
  const deps = { ...makeMediaQuery(null, "/ok.jpg"), ...makeImageBucketStub(), signingKey };
  await deps.bucket.put(GONE_KEY, "gone", {});
  const origin = makeCountingImageFetch(200, photos.png);

  const res = await serveImage({ ...deps, ...origin }, "p", "h160");
  expect(res.status).toBe(200);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(photos.png);
  expect(origin.calls()).toBe(1);
});

it("executes 3 SQL statements on a cold fill and 1 SQL statement on a warm R2 hit", async () => {
  const state: PointState = { image: "/ok.jpg", bangumi_id: "42", tombstoned: false };
  const db = makeCountingMediaQuery(state);
  const r2 = makeImageBucketStub();
  const cold = await serveImage({ query: db.query, bucket: r2.bucket, signingKey, fetchImpl: stubOrigin(200, "image/png") }, "p", "h160");
  expect(cold.status).toBe(200);
  expect(db.kinds).toEqual(["select", "select", "insert"]);
  expect(db.joins).toEqual([1, 1, 0]);

  db.kinds.length = 0;
  const warm = await serveImage({ query: db.query, bucket: r2.bucket, signingKey, fetchImpl: stubOrigin(500, null) }, "p", "h160");
  expect(warm.status).toBe(200);
  expect(db.kinds).toEqual(["select"]);
});

it("aborts commit when the point is tombstoned concurrently during an origin pull", async () => {
  const state: PointState = { image: "/ok.jpg", bangumi_id: "42", tombstoned: false };
  const db = makeCountingMediaQuery(state);
  const r2 = makeImageBucketStub();
  const fetchImpl: ImageFetchLike = () => {
    state.tombstoned = true;
    return Promise.resolve(new Response(photos.png, { status: 200, headers: relay }));
  };

  await expectPlaceholder(await serveImage({ query: db.query, bucket: r2.bucket, signingKey, fetchImpl }, "p", "h160"));
  expect(r2.images()).toEqual([]);
  expect(db.kinds).toEqual(["select", "select"]);
});
