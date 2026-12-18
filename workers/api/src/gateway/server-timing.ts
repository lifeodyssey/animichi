/**
 * Staging's public popularity read answers `Server-Timing` with the gateway's
 * own share of the request, appended beside catalog's `db-connect`, `db-query`
 * and `total` (`workers/catalog/src/server-timing.ts`): the coarse rate-limit
 * check (`edge-rate-limit`), the service-binding forward to catalog
 * (`edge-catalog`), and the gateway's total (`edge-total`).
 *
 * The header carries metric names and milliseconds only (`edge-catalog;dur=82.0,…`).
 * A name is one of the literals below, never a host, a credential or anything
 * the request sent, with no descriptions. Only staging writes it (`APP_ENV ===
 * "staging"`, fail-closed): timings in a public answer are an exposure of their
 * own, and only staging, behind Cloudflare Access, needs the reading.
 */
import type { MiddlewareHandler } from "hono";
import type { Env } from "../env.ts";

/** The route the gateway times on staging, matching catalog's own `serverTiming`. */
export const TIMED_PUBLIC_CATALOG_PATH = "/catalog/public/popular";

/** The segments the gateway times, by the metric name the header gives each. */
type TimedSegment = "edge-rate-limit" | "edge-catalog";
type MetricName = TimedSegment | "edge-total";

/** How route code times one segment of its work. */
export interface EdgeSegmentTimer {
  measure<T>(segment: TimedSegment, work: () => PromiseLike<T>): Promise<T>;
}

/** One timed request's recorder, held in Hono context while the route runs. */
export interface EdgeTimingRecorder {
  readonly timer: EdgeSegmentTimer;
  headerValue(): string | null;
}

const UNTIMED: EdgeSegmentTimer = {
  measure: async (_segment, work) => await work(),
};

/** Whether this Worker is staging's, read fail-closed from `APP_ENV`. */
function onStaging(env: Pick<Env, "APP_ENV">): boolean {
  return env.APP_ENV === "staging";
}

function metricEntry(name: MetricName, durationMs: number): string {
  return `${name};dur=${Math.max(0, durationMs).toFixed(1)}`;
}

async function timed<T>(entries: string[], segment: TimedSegment, work: () => PromiseLike<T>): Promise<T> {
  const startedAt = performance.now();
  try {
    return await work();
  } finally {
    entries.push(metricEntry(segment, performance.now() - startedAt));
  }
}

function formatTimingHeader(entries: readonly string[], startedAt: number): string | null {
  if (entries.length === 0) return null;
  return [...entries, metricEntry("edge-total", performance.now() - startedAt)].join(",");
}

function createRecorder(): EdgeTimingRecorder {
  const entries: string[] = [];
  const startedAt = performance.now();
  return {
    timer: { measure: (segment, work) => timed(entries, segment, work) },
    headerValue: () => formatTimingHeader(entries, startedAt),
  };
}

function isReadableMethod(method: string): boolean {
  return method === "GET" || method === "HEAD";
}

/**
 * The gateway's `Server-Timing` middleware for staging's public popularity read.
 * Mounted outside `headAnswer` and the route handler, so HEAD response cleanup
 * and thrown binding errors answered by `app.onError` are included in
 * `edge-total`, while a 400 rejected before any timed step leaves no header.
 * Uses `c.header(..., { append: true })` so an immutable service-binding
 * response is cloned cleanly and catalog's own `Server-Timing` is preserved.
 */
export const popularServerTiming: MiddlewareHandler<{
  Bindings: Env;
  Variables: { edgeTiming?: EdgeTimingRecorder };
}> = async (c, next) => {
  if (!onStaging(c.env) || !isReadableMethod(c.req.method)) {
    await next();
    return;
  }
  const recorder = createRecorder();
  c.set("edgeTiming", recorder);
  await next();
  const header = recorder.headerValue();
  if (header !== null) c.header("Server-Timing", header, { append: true });
};

/** The segment timer for the request: active on staging's popular read, no-op elsewhere. */
export function edgeSegmentTimer(recorder: EdgeTimingRecorder | undefined): EdgeSegmentTimer {
  return recorder?.timer ?? UNTIMED;
}
