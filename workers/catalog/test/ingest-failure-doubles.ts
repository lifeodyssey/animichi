/**
 * The doubles an ingest failure is driven through in the worker pool: an
 * Anitabi upstream answering through the egress, a store that records what a
 * failure parks, and the ingest run over the two. Two suites build them, so
 * they are named here once, for what they construct
 * (`.claude/rules/naming-ownership.md`): `ingest-failure.worker.test.ts` holds
 * the failure taxonomy, `upstream-alarm.worker.test.ts` the alarms a park
 * raises.
 */
import { expect } from "vitest";
import {
  DEFAULT_INGEST_TTL,
  IngestBangumi,
  type IngestPublisher,
  type IngestResult,
  type IngestSource,
  type IngestStore,
} from "../src/ingest/ingest-bangumi";
import { IngestErrorCode } from "../src/ingest/ingest-failure";
import type { FailureOptions } from "../src/ingest/jobs";
import type { UpstreamReport } from "../src/ingest/upstream-alarm";
import { fetchAnitabiPoints, type FetchLike } from "../src/ingest/sources";
import { lenientEgressFetch, stubEgressSigningKey } from "./egress-stub";
import { claimOn } from "./fixtures/job-claim";
import { fakeSleep, mockFetchSequence } from "./mock-fetch-sequence";

export const WORK = "276";

export interface Upstream {
  source: IngestSource;
  requests: () => number;
  waits: number[];
}

/** Anitabi answering every request with `status`; Bangumi answers normally. */
export function anitabiAnswering(status: number): Upstream {
  const { fetch, callCount } = mockFetchSequence([1, 2, 3].map(() => ({ status, body: null })));
  // The service relays the upstream's answer, so the double stamps the relayed
  // marker: an answer that reached us through the egress.
  const upstream = anitabiAnsweringWith(lenientEgressFetch(fetch));
  return { ...upstream, requests: callCount };
}

/**
 * The same double over an arbitrary fetch, passed through untouched — the
 * caller's double carries whatever markers its scenario is about, so a
 * refusal from OUR egress stays marked as ours.
 */
export function anitabiAnsweringWith(fetch: FetchLike): Upstream {
  const { sleep, waits } = fakeSleep();
  let requests = 0;
  const count = () => requests;
  const retry = { sleep, jitterMs: (ms: number) => ms };
  const source: IngestSource = {
    fetchBangumi: () => Promise.resolve({ id: 276 }),
    fetchPoints: (bangumiId) =>
      fetchAnitabiPoints(bangumiId, {
        fetchImpl: (url, init) => {
          requests += 1;
          return fetch(url, init);
        },
        egressSigningKey: stubEgressSigningKey(),
        retry,
      }),
  };
  return { source, requests: count, waits };
}

/** Anitabi answering points with no usable coordinate, as the upstream now does. */
export function anitabiWithoutCoordinates(pointCount = 3): Upstream {
  const points = Array.from({ length: pointCount }, (_, index) => ({ id: `p${String(index + 1)}`, name: `点${String(index + 1)}` }));
  return anitabiAnsweringWith(lenientEgressFetch(mockFetchSequence([{ status: 200, body: points }]).fetch));
}

/** Anitabi answering three points of which only the last carries a coordinate. */
export function anitabiWithMixedCoordinates(): Upstream {
  const points = [
    { id: "p1", name: "点1" },
    { id: "p2", name: "点2" },
    { id: "p3", name: "点3", geo: [34.8894, 135.8077] },
  ];
  return anitabiAnsweringWith(lenientEgressFetch(mockFetchSequence([{ status: 200, body: points }]).fetch));
}

export interface Parked {
  store: IngestStore;
  failures: FailureOptions[];
  liveRefusals: Set<string>;
  liveCoordinateLess: Set<string>;
}

/** What the store does with a park: record it, or answer that the claim moved on. */
export interface ParkOptions {
  claimLost?: boolean;
}

export function parkedStore(options: ParkOptions = {}): Parked {
  const failures: FailureOptions[] = [];
  const liveRefusals = new Set<string>();
  const liveCoordinateLess = new Set<string>();
  const store: IngestStore = {
    acquire: (id) => Promise.resolve(claimOn(id)),
    guard: () => Promise.resolve("ready"),
    ensurePending: () => Promise.resolve(),
    release: () => Promise.resolve("recorded"),
    markDone: () => Promise.resolve("recorded"),
    markFailed: (_claim, opts) => park(options, failures, opts),
    hasLiveFailure: (code, upstream) => Promise.resolve(liveOf(code, liveRefusals, liveCoordinateLess).has(upstream)),
    saveRawBangumi: () => Promise.resolve(),
    saveRawAnitabi: () => Promise.resolve(),
  };
  return { store, failures, liveRefusals, liveCoordinateLess };
}

/** Record the park, unless the store answers that another run took the claim over. */
function park(options: ParkOptions, failures: FailureOptions[], opts: FailureOptions): Promise<"recorded" | "claim_lost"> {
  if (options.claimLost === true) return Promise.resolve("claim_lost");
  failures.push(opts);
  return Promise.resolve("recorded");
}

/** The live episodes the store holds of one kind: a refusal and a coordinate-less answer are told apart. */
function liveOf(code: IngestErrorCode, refusals: Set<string>, coordinateLess: Set<string>): Set<string> {
  return code === IngestErrorCode.UpstreamRefused ? refusals : coordinateLess;
}

const unusedPublisher: IngestPublisher = { publish: () => Promise.reject(new Error("must not publish")) };

/**
 * A publisher that stored `pointCount` points: the enrich step of a work whose
 * upstream answer held points, all of them, or none of them, usable.
 */
export function publishing(pointCount: number): IngestPublisher {
  return { publish: () => Promise.resolve({ pointCount }) };
}

export async function ingestAgainst(upstream: Upstream, parked: Parked, raised: UpstreamReport[] = []): Promise<FailureOptions> {
  const ingest = boundIngest(upstream, parked, raised);
  await expect(ingest.ingest(WORK)).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
  return firstParked(parked);
}

/**
 * The same ingest where the failure is OURS (#1792): an egress refusal parks
 * and reports a failed status rather than being rethrown as an upstream 502 —
 * the upstream never answered, and the ceiling clears within the hour.
 */
export async function ingestParkedAgainst(upstream: Upstream, parked: Parked, raised: UpstreamReport[] = []): Promise<FailureOptions> {
  const result = await boundIngest(upstream, parked, raised).ingest(WORK);
  expect(result.status).toBe("failed");
  return firstParked(parked);
}

/** The ingest over `upstream` whose publish stored `pointCount` points. */
export function ingestStoring(
  upstream: Upstream, parked: Parked, pointCount: number, raised: UpstreamReport[] = [],
): Promise<IngestResult> {
  return ingestOutcome(upstream, parked, raised, publishing(pointCount));
}

/** The ingest's own result, for a run whose fenced writes answer that the claim moved on. */
export function ingestOutcome(
  upstream: Upstream, parked: Parked, raised: UpstreamReport[] = [], publisher: IngestPublisher = unusedPublisher,
): Promise<IngestResult> {
  return boundIngest(upstream, parked, raised, publisher).ingest(WORK);
}

function boundIngest(
  upstream: Upstream, parked: Parked, raised: UpstreamReport[], publisher: IngestPublisher = unusedPublisher,
): IngestBangumi {
  const alarm = { upstreamAlarm: (report: UpstreamReport) => { raised.push(report); } };
  return new IngestBangumi(upstream.source, parked.store, publisher, DEFAULT_INGEST_TTL, alarm);
}

function firstParked(parked: Parked): FailureOptions {
  const [failure] = parked.failures;
  if (failure === undefined) throw new Error("the failure was not parked");
  return failure;
}
