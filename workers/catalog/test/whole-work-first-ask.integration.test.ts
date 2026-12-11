/**
 * The first ask for a work nobody has fetched: the whole work is fetched and
 * stored inside the request, and every point is answered, not the upstream's
 * first ten. The pieces of this path that must hold are the ones August's
 * attempt got wrong (the fetch died silently after the response) and the ones a
 * request-held claim can get wrong: two askers, a caller who leaves, an
 * upstream that is slow or refuses, and a work that has nothing usable.
 *
 * The upstream is a stand-in that counts what it is asked, by operation.
 */
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { pointsByBangumiId, workPointsDb } from "../src/adapters/inbound/http/work-points";
import type { CatalogPrisma } from "../src/db/prisma";
import { ANITABI_EGRESS_BASE_URL } from "../src/ingest/anitabi-egress";
import { catalogIngestBangumi } from "../src/ingest/ingest-bangumi";
import { RequestBudget } from "../src/ingest/request-budget";
import { deferred } from "./deferred";
import { stubEgressSigningKey } from "./egress-stub";
import { unanswered } from "./fakes/unanswered-request";
import { databaseDescribe, openPlaneSeams, truncateCatalogPool, type PlaneSeams } from "./integration-db";
import { jsonResponse, relayedResponse } from "./integration-upstream-stubs";

const WORK = "276";
const SUBJECT = { id: 276, name: "響け！ユーフォニアム" };
const POINT_COUNT = 25;

/** A whole work: more points than the preview's ten, every one with a position. */
const WHOLE = Array.from({ length: POINT_COUNT }, (_, index) => ({
  id: `p${String(index + 1)}`, name: `点${String(index + 1)}`, image: `/p${String(index + 1)}.jpg`,
  ep: index + 1, s: 60 * (index + 1), geo: [34.85 + index / 1000, 135.8 + index / 1000],
}));
const LITE = WHOLE.slice(0, 10);

let pool: pg.Pool;
let query: CatalogPrisma;
let seams: PlaneSeams;
let requested: string[] = [];
let answerPoints: (signal: AbortSignal | undefined) => Promise<Response>;
/** Whether the egress's one ceiling is spent: it then refuses every operation, the preview as the full payload. */
let ceilingSpent = false;

/** The stand-in upstream: every request is recorded; `answerPoints` decides the full-payload route. */
function upstream(url: string, init?: { signal?: AbortSignal }): Promise<Response> {
  requested.push(url);
  if (url.includes("/v0/subjects/")) return Promise.resolve(jsonResponse(SUBJECT));
  if (ceilingSpent && url.startsWith(ANITABI_EGRESS_BASE_URL)) return Promise.resolve(refusal("ceiling"));
  if (url.startsWith(`${ANITABI_EGRESS_BASE_URL}/anitabi/lite/`)) {
    return Promise.resolve(relayedResponse({ litePoints: LITE, pointsLength: POINT_COUNT }));
  }
  return answerPoints(init?.signal);
}

const operations = () => requested.map((url) => url.split("/").slice(-2, -1)[0] ?? url);
/** What the egress counted: the Bangumi subject is not behind it. */
const anitabiOperations = () => operations().filter((operation) => operation !== "subjects");
const refusal = (reason: string) => new Response("", { status: 429, headers: { "x-egress-response": "refused-here", "x-egress-refusal": reason } });

/** A read as the route makes it: this request's budget (its time limit under the test's hand) and its caller. */
function ask(limit = new AbortController(), caller?: AbortSignal) {
  const budget = new RequestBudget({ now: () => 0, timeout: () => limit.signal });
  return pointsByBangumiId(workPointsDb(query, stubEgressSigningKey(), caller, { budget }), WORK);
}

async function job(): Promise<{ status: string; error_code: string | null } | undefined> {
  const { rows } = await pool.query<{ status: string; error_code: string | null }>(
    "select status, error_code from ingest_jobs where work_id = $1", [WORK],
  );
  return rows[0];
}

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
}, 120_000);

beforeEach(async () => {
  await truncateCatalogPool(pool);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", (input: string, init?: { signal?: AbortSignal }) => upstream(input, init));
  requested = [];
  ceilingSpent = false;
  answerPoints = () => Promise.resolve(relayedResponse(WHOLE));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await seams.dispose();
});

databaseDescribe("the first ask for a work nobody has fetched", () => {
  it("answers every point of the work, stores them, and asks the upstream for the work once", async () => {
    const result = await ask();

    expect(result.partial).toBeUndefined();
    expect(result.rows).toHaveLength(POINT_COUNT);
    expect(await workPointsDb(query).pointsForBangumi(WORK)).toHaveLength(POINT_COUNT);
    expect(operations().filter((operation) => operation === "points")).toHaveLength(1);
    expect(operations()).not.toContain("lite");
    expect((await job())?.status).toBe("done");
  });

  it("answers that the work has no points, without asking for a preview, when the upstream has none", async () => {
    answerPoints = () => Promise.resolve(relayedResponse([]));

    const result = await ask();

    expect(result).toMatchObject({ rows: [] });
    expect(result.partial).toBeUndefined();
    expect(operations()).not.toContain("lite");
  });

  it("does not ask again on the second ask when the whole work arrived without one usable position", async () => {
    answerPoints = () => Promise.resolve(relayedResponse(WHOLE.map(({ id, name, image, ep, s }) => ({ id, name, image, ep, s }))));

    const first = await ask();
    const second = await ask();

    expect(first.partial).toBe(true);
    expect(second.partial).toBe(true);
    expect(operations().filter((operation) => operation === "points")).toHaveLength(1);
    expect(operations()).not.toContain("lite");
  });
});

databaseDescribe("the first ask when the whole fetch cannot finish", () => {
  it("answers the first ten and leaves the work queued when the upstream outlasts the time limit", async () => {
    const limit = new AbortController();
    answerPoints = (signal) => { queueMicrotask(() => { limit.abort(new DOMException("limit", "TimeoutError")); }); return unanswered(signal ?? limit.signal); };

    const result = await ask(limit);

    expect(result.partial).toBe(true);
    expect(result.rows).toHaveLength(LITE.length);
    expect(await job()).toMatchObject({ status: "pending" });
    expect(await workPointsDb(query).pointsForBangumi(WORK)).toEqual([]);
  });

  it("answers a sync in progress, asks for no preview, and keeps the work parked when the egress's ceiling is spent", async () => {
    ceilingSpent = true;

    const result = await ask();

    expect(result).toMatchObject({ rows: [], partial: true });
    expect(anitabiOperations()).toEqual(["points"]);
    expect(await job()).toMatchObject({ status: "failed", error_code: "egress_refused" });
  });

  it("answers the first ten, and keeps the work parked, when the egress's own upstream timeout refuses the full payload", async () => {
    answerPoints = () => Promise.resolve(refusal("upstream-timeout"));

    const result = await ask();

    expect(result.partial).toBe(true);
    expect(result.rows).toHaveLength(LITE.length);
    expect(await job()).toMatchObject({ status: "failed", error_code: "egress_refused" });
  });

  it("asks the upstream for the work once when two askers come together", async () => {
    const gate = deferred();
    const arrived = deferred();
    answerPoints = async () => { arrived.settle(); await gate.promise; return relayedResponse(WHOLE); };

    const first = ask();
    await arrived.promise;
    const second = await ask();
    gate.settle();

    expect(second).toMatchObject({ rows: [], partial: true });
    expect((await first).rows).toHaveLength(POINT_COUNT);
    expect(operations().filter((operation) => operation === "points")).toHaveLength(1);
  });

  it("leaves no half of the work, and the work free to claim, when the asker leaves", async () => {
    const caller = new AbortController();
    answerPoints = (signal) => { queueMicrotask(() => { caller.abort(new Error("the asker left")); }); return unanswered(signal ?? caller.signal); };

    await expect(ask(new AbortController(), caller.signal)).rejects.toThrow("the asker left");

    expect(await workPointsDb(query).pointsForBangumi(WORK)).toEqual([]);
    expect(await job()).toMatchObject({ status: "pending" });
    answerPoints = () => Promise.resolve(relayedResponse(WHOLE));
    expect(await catalogIngestBangumi(query, stubEgressSigningKey()).ingest(WORK)).toEqual({ status: "ingested", pointCount: POINT_COUNT });
  });
});
