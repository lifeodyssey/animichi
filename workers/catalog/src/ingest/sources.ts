/**
 * Upstream source fetchers for the ingest pipeline.
 *
 * Ported from the Python clients (`backend/clients/anitabi.py`,
 * `backend/clients/bangumi.py`): same endpoints/params, Workers-native fetch.
 * Retry (bounded backoff, `Retry-After` honored, a timeout per attempt and a
 * deadline per call) lives in `./retry`; sending one request through it is
 * `./upstream-call`. A caller's `signal` reaches every request in flight.
 *
 *   Anitabi GET {egress}/anitabi/points/{id} — the egress service (#1792)
 *     calls api.anitabi.cn/bangumi/{id}/points/detail?haveImage=true; the
 *     only path to anitabi, signed and ceiling-guarded. Direct upstream
 *     access no longer exists.
 *   Bangumi GET {base}/v0/subjects/{id} (base api.bgm.tv, fetched directly)
 *
 * Nothing here takes a URL: a fetch is an {@link UpstreamRequest} — an
 * enumerated operation plus a validated bangumi id — and `./upstream-requests`
 * builds the URL from it. The egress endpoint and `fetch` are injectable for
 * tests; without the signing key the anitabi fetchers refuse (fail closed).
 * Return shapes are verbatim upstream JSON, destined straight for the raw
 * zone — parsing is downstream.
 */

import type { RetryOptions } from "./retry";
import { requireEgressSigningKey, signedEgressFetch, type AnitabiOperation } from "./anitabi-egress";
import type { ReserveDistinctWork } from "./daily-distinct";

export type { ReserveDistinctWork };
import { fetchJson, postJson } from "./upstream-call";
import type { UpstreamRequest } from "./upstream-requests";

export { UpstreamFetchError, UpstreamNotFoundError, UpstreamRefusedError, type UpstreamName } from "./upstream-failures";

/** Minimal fetch surface we depend on; satisfied by the global `fetch`. */
export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; headers?: { get(name: string): string | null }; json: () => Promise<unknown> }>;

/** Injectable knobs for the source fetchers (defaulted for prod). */
export interface SourceConfig {
  fetchImpl?: FetchLike;
  /** The anitabi egress signing key (#1792) — REQUIRED for the anitabi
   *  fetchers, which refuse without it (fail closed). Bangumi does not use it. */
  egressSigningKey?: string;
  bangumiBaseUrl?: string;
  /** Retry knobs (bounded backoff, `Retry-After` cap, attempt timeout, call deadline); defaulted for prod. */
  retry?: RetryOptions;
  /** Injectable clock for the request signature; defaulted to `Date.now`. */
  nowMs?: () => number;
  /** The caller's cancellation (a request's signal, a cron pass's deadline): it aborts the request in flight, and no retry starts after it. */
  signal?: AbortSignal;
  /**
   * The distinct-work reservation (`./daily-distinct`): consulted PER ATTEMPT
   * of an anitabi egress request, immediately before the request leaves, so
   * a retry crossing UTC midnight charges the day the retried call lands in
   * — or refuses to leave at all when that day's ledger has no room.
   */
  reserveWork?: ReserveDistinctWork;
}

/**
 * What a caller hands every upstream call it makes: the egress signing key,
 * its own cancellation, and the optional retry policy + distinct-work
 * reservation the pass carries. The reservation closure (`./daily-distinct`)
 * is present on the production cron composition, where a work's spend must be
 * counted before the egress is ever called; it is absent in tests, which
 * exercise the pipeline without a ledger.
 */
export type UpstreamAccess = Pick<SourceConfig, "egressSigningKey" | "signal" | "retry" | "reserveWork">;

/** Search-specific Bangumi knobs; `limit` is sent as a query parameter. */
export interface BangumiSearchConfig extends SourceConfig {
  limit?: number;
}

/** A single raw Anitabi point (legacy or official schema; kept verbatim). */
export type AnitabiPoint = Record<string, unknown>;

/** A raw Bangumi subject payload (kept verbatim for the raw zone). */
export type BangumiSubject = Record<string, unknown>;

/** A search result subject with its stable id normalized to a string. */
export type BangumiSearchSubject = BangumiSubject & { id: string };

export const BANGUMI_FETCH_N = 8;

/** Fetch the raw pilgrimage point list for a bangumi id, through the egress service. */
export async function fetchAnitabiPoints(
  bangumiId: string,
  cfg: SourceConfig = {},
): Promise<AnitabiPoint[]> {
  const body = await fetchAnitabi("points", bangumiId, cfg);
  return normalizePoints(body);
}

/** The scheduled request budget counts calls through this single signed transport. */
async function fetchAnitabi(operation: AnitabiOperation, bangumiId: string, cfg: SourceConfig): Promise<unknown> {
  const signingKey = requireEgressSigningKey(cfg);
  const doFetch = signedEgressFetch(signingKey, cfg.fetchImpl ?? fetch, cfg.nowMs ?? Date.now);
  const request: UpstreamRequest = { upstream: "anitabi", operation, bangumiId };
  return await fetchJson(request, { ...cfg, fetchImpl: doFetch });
}

/** Fetch the raw subject metadata for a bangumi id from Bangumi v0. */
export async function fetchBangumiSubject(
  bangumiId: string,
  cfg: SourceConfig = {},
): Promise<BangumiSubject> {
  const body = await fetchJson({ upstream: "bangumi", operation: "subject", bangumiId }, cfg);
  return expectObject(body);
}

/** Return Bangumi anime subjects in upstream relevance order, capped by `limit`. */
export async function fetchBangumiSubjects(
  keywords: string,
  cfg: BangumiSearchConfig = {},
): Promise<BangumiSearchSubject[]> {
  const limit = cfg.limit ?? BANGUMI_FETCH_N;
  const request: UpstreamRequest = { upstream: "bangumi", operation: "search-subjects", limit };
  const body = JSON.stringify({ keyword: keywords, filter: { type: [BANGUMI_TYPE_ANIME] } });
  return searchSubjects(await postJson(request, body, cfg), limit);
}

/** Bangumi subject type for anime (v0 `filter.type`); matches the Python client. */
const BANGUMI_TYPE_ANIME = 2;

/** Read valid subjects from a paged search body without changing relevance order. */
function searchSubjects(body: unknown, limit: number): BangumiSearchSubject[] {
  if (!isObject(body)) return [];
  const list = body.data;
  if (!Array.isArray(list)) return [];
  return list.filter(isObject).flatMap(normalizeSubject).slice(0, limit);
}

/** Normalize one subject id; omit malformed entries from the search result. */
function normalizeSubject(subject: Record<string, unknown>): BangumiSearchSubject[] {
  const id = subjectId(subject);
  return id ? [{ ...subject, id }] : [];
}

/** Coerce a subject's `id` (number or numeric string) to a string id, else null. */
function subjectId(subject: Record<string, unknown>): string | null {
  const id = subject.id;
  if (typeof id === "number") return String(id);
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** Normalize Anitabi's {data|points: [...]} / bare-array shapes to a point list. */
function normalizePoints(body: unknown): AnitabiPoint[] {
  if (Array.isArray(body)) return body.filter(isObject);
  if (!isObject(body)) throw new Error("Unexpected Anitabi response structure");
  const list = body.data ?? body.points;
  if (Array.isArray(list)) return list.filter(isObject);
  throw new Error("Unexpected Anitabi response structure");
}

/** Narrow an unknown JSON value to a plain object, else throw. */
function expectObject(body: unknown): Record<string, unknown> {
  if (!isObject(body)) throw new Error("Expected a JSON object response");
  return body;
}

/** Type guard: a non-null, non-array object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
