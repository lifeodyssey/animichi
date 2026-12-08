import pg from "pg";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { DEFAULT_ATTEMPT_TIMEOUT_MS } from "../src/ingest/retry";
import { REQUEST_BUDGET_MS, WHOLE_WORK_LIMIT_MS } from "../src/ingest/request-budget";
import { catalogRequest } from "./catalog-request";
import { abortTimeoutsFiredByHand } from "./fakes/abort-timeout";
import { unanswered } from "./fakes/unanswered-request";
import { deferred } from "./deferred";
import { databaseDescribe, directPoolConfig, planeDatabaseUrl, truncateCatalogPool } from "./integration-db";

// `src/index.ts` exports a `WorkerEntrypoint`; plain Node has no workerd module to load it from.
vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;

    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

/**
 * SUT: the request path's upstream calls — `pointsByBangumiId`'s whole-work fetch and its
 * anitabi `/lite` fallback through the egress service, and the Bangumi search behind `resolve` —
 * driven through the whole Hono app against the suite database.
 *
 * The upstream is a stub that answers scripted statuses and then never answers,
 * rejecting only when its own request signal aborts, as `fetch` does. Time is
 * the test's hand: `Date` is vitest's fake and each `AbortSignal.timeout` fires when the test fires it (`./fakes/abort-timeout`).
 */

let pool: pg.Pool;

/** An egress answer with the service's relayed marker. */
function relayed(status: number): Response {
  return new Response(null, { status, headers: { "x-egress-response": "relayed-upstream" } });
}

/** The upstream: answers `statuses` in order, then never answers. Records each call's signal. */
function scriptedUpstream(statuses: readonly number[]) {
  const signals: AbortSignal[] = [];
  const arrivals = [deferred(), deferred(), deferred(), deferred()];
  vi.stubGlobal("fetch", (_input: unknown, init?: RequestInit) => {
    const signal = init?.signal ?? AbortSignal.abort(new Error("the upstream call carried no signal"));
    arrivals[signals.length]?.settle();
    signals.push(signal);
    const status = statuses.at(signals.length - 1);
    return status === undefined ? unanswered(signal) : Promise.resolve(relayed(status));
  });
  const arrival = (n: number) => arrivals[n]?.promise ?? Promise.reject(new Error(`no arrival ${String(n)} is tracked`));
  return { signals, called: async (n: number) => { await arrival(n); return signals[n]; } };
}

function post(path: string, payload: unknown, signal?: AbortSignal): Promise<Response> {
  const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal };
  return catalogRequest(path, init, { ENVIRONMENT: "test", DATABASE_URL: planeDatabaseUrl() });
}

function pointsPreview(bangumiId: string): Promise<Response> {
  return post("/catalog/points-by-bangumi-id", { bangumi_id: bangumiId });
}

beforeAll(async () => {
  pool = new pg.Pool(directPoolConfig(planeDatabaseUrl()));
  await truncateCatalogPool(pool);
}, 120_000);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await pool.end();
});

databaseDescribe("pointsByBangumiId: an upstream that never answers", () => {
  it("ends the whole fetch at its attempt timeout, then gives the preview what is left of the edge's 25 s", async () => {
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    const armed = abortTimeoutsFiredByHand();
    const upstream = scriptedUpstream([]);
    const response = pointsPreview("460400");
    await upstream.called(0);
    await upstream.called(1);
    expect(armed.map((timeout) => timeout.ms)).toEqual([WHOLE_WORK_LIMIT_MS, DEFAULT_ATTEMPT_TIMEOUT_MS, DEFAULT_ATTEMPT_TIMEOUT_MS]);
    vi.setSystemTime(DEFAULT_ATTEMPT_TIMEOUT_MS);
    armed.slice(1).forEach((timeout) => { timeout.fire(); });
    const preview = await upstream.called(2);
    expect(armed.at(-1)?.ms).toBe(REQUEST_BUDGET_MS - DEFAULT_ATTEMPT_TIMEOUT_MS);
    vi.setSystemTime(REQUEST_BUDGET_MS);
    armed.at(-1)?.fire();
    expect(preview?.aborted).toBe(true);
    expect((await response).status).toBe(502);
    expect(upstream.signals).toHaveLength(3);
  });
});

/**
 * Every procedure that reaches upstream on the request path. An outage would
 * answer 502 (pointsByBangumiId) or `upstream_unavailable` (resolve); a cancel
 * answers oRPC's generic 500 to a caller that is no longer there.
 */
const CANCELLABLE = [
  // The first ask fetches the subject and the whole work side by side.
  ["/catalog/points-by-bangumi-id", { bangumi_id: "460401" }, 2],
  ["/catalog/resolve", { query: "取消された題名" }, 1],
] as const;

databaseDescribe("request-path upstream calls: a caller that cancels", () => {
  it.each(CANCELLABLE)("%s aborts its upstream calls in flight with the caller's own reason", async (path, payload, calls) => {
    const upstream = scriptedUpstream([]);
    const caller = new AbortController();
    const reason = new Error("the edge gave up");
    const response = post(path, payload, caller.signal);
    const inFlight = await upstream.called(0);
    caller.abort(reason);
    expect(inFlight?.reason).toBe(reason);
    expect((await response).status).toBe(500);
    expect(upstream.signals).toHaveLength(calls);
  });
});

/** The upstream for a first ask that succeeds: the subject, and the whole work behind the egress's relayed marker. */
function wholeWorkUpstream(input: unknown): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  if (url.includes("/v0/subjects/")) return Promise.resolve(Response.json({ id: 460402, name: "響け！ユーフォニアム" }));
  const points = [{ id: "held-1", name: "宇治橋", geo: [34.89, 135.8] }];
  return Promise.resolve(new Response(JSON.stringify(points), { headers: { "x-egress-response": "relayed-upstream" } }));
}

databaseDescribe("the first ask's whole-work run, through the whole Hono app", () => {
  it("is handed to the invocation's waitUntil, so a caller who leaves cannot end the invocation before the claim is given back", async () => {
    vi.stubGlobal("fetch", wholeWorkUpstream);
    const held: Promise<unknown>[] = [];
    const ctx = { waitUntil: (run: Promise<unknown>) => { held.push(run); }, passThroughOnException: () => undefined } as unknown as ExecutionContext;
    const init = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bangumi_id: "460402" }) };

    const response = await catalogRequest("/catalog/points-by-bangumi-id", init, { ENVIRONMENT: "test", DATABASE_URL: planeDatabaseUrl() }, ctx);

    expect(response.status).toBe(200);
    expect(held).toHaveLength(1);
  });
});
