/**
 * Per-work ingest for the daily run (#1006 AC1/AC4/AC6 production adapter).
 *
 * ingestRunWork runs the fetch -> raw -> history -> enrich -> publish pipeline
 * for one work within a run, consuming the run's budget and reporting a
 * source-aware outcome. A failed work never reaches publish, so the run records
 * no published marker for it. Provenance is written inside enrich's own
 * transaction, so a refused enrich rolls it back with the catalog rows while the
 * raw payloads and raw-history rows written before it stay as evidence.
 *
 * The pass's deadline travels in `upstream.signal` and reaches both fetches.
 * Once it has passed the work reports `exhausted`, as for a spent budget: the
 * run stops there and records its attempt, and a fetch the deadline cut off is
 * never tallied as its source failing.
 */
import { canSpendWork, spendRequests, spendWork, type Budget } from "./budgets";
import type { RunSource, RunWorkOutcome } from "./daily-run";
import { appendRawHistory } from "./raw-history";
import type { CatalogPrisma } from "../db/prisma";
import { saveRawAnitabi, saveRawBangumi } from "./raw-store";
import { enrichWork } from "../enrich/enrich";
import { noCoordinatesCause } from "./ingest-failure";
import {
  fetchAnitabiPoints,
  fetchBangumiSubject,
  type AnitabiPoint,
  type BangumiSubject,
  type UpstreamAccess,
} from "./sources";

/** The upstream fetch-outcome for one work, or null when the subject fails. */
/** The fetch result: an ok payload pair, or the exact source that failed. */
type FetchResult =
  | { ok: true; subject: BangumiSubject; points: AnitabiPoint[] }
  | { ok: false; source: RunSource; attempted: readonly RunSource[]; reason: string }
  | { ok: false; denied: true };

/** The narrowed ok sub-variant used after the failure guard. */
type OkFetch = Extract<FetchResult, { ok: true }>;


/**
 * Ingest a work within a run; consumes budget and returns a source outcome.
 *
 * When the pass carries the distinct-work reservation (`upstream.reserveWork`
 * — the production cron composition's atomic UTC ledger, `./daily-distinct`),
 * the spend is counted IMMEDIATELY BEFORE the Anitabi egress request and
 * after the Bangumi subject fetch — the exact boundary the egress service's
 * own ledger counts at. A reservation made before the subject fetch (the r4
 * shape) charged the day the pass STARTED the work in; a subject fetch that
 * straddles UTC midnight then sent the points request into the new day
 * uncounted, because the new day's ledger never saw the reservation. A
 * subject failure spends nothing at all, matching the zero egress traffic it
 * produced. A denied admission reads exactly like a spent budget —
 * `exhausted`, so the run stops cleanly and stays resumable — because the
 * next work could not be admitted either.
 */
export async function ingestRunWork(
  query: CatalogPrisma,
  bangumiId: string,
  runId: string,
  budget: Budget,
  upstream: UpstreamAccess = {},
): Promise<RunWorkOutcome> {
  if (passOver(upstream) || !canSpendWork(budget)) return { outcome: "exhausted" };
  const fetched = await fetchSources(bangumiId, upstream, budget);
  if (!fetched.ok) return fetchFailure(fetched, upstream);
  if (fetched.points.length === 0) return { outcome: "empty", source: "anitabi", reason: "no points" };
  await writeRaw(query, runId, bangumiId, fetched);
  return publish(query, bangumiId, fetched.points.length);
}

/** Whether the pass's deadline has passed: no work starts, and no cut-off fetch is tallied. */
function passOver(upstream: UpstreamAccess): boolean {
  return upstream.signal?.aborted === true;
}

/** A failed fetch is its source's failure, unless the pass's deadline cut it off or the ledger denied the work. */
function fetchFailure(fetched: Extract<FetchResult, { ok: false }>, upstream: UpstreamAccess): RunWorkOutcome {
  if (passOver(upstream) || "denied" in fetched) return { outcome: "exhausted" };
  return { outcome: "fetchFailed", source: fetched.source, attempted: fetched.attempted, reason: fetched.reason };
}

/**
 * Fetch both sources strictly in egress order: the Bangumi subject first —
 * it spends nothing the distinct-work ledger counts — then the reservation
 * IMMEDIATELY BEFORE the Anitabi egress request, so the ledger charge lands
 * on the UTC day the egress call itself will land in even when the subject
 * fetch straddled midnight.
 *
 * The BUDGET accounting mirrors exactly what the upstream saw, in three
 * cases the r5 ordering collapsed into one:
 *
 *   - subject failure: the work WAS attempted and one Bangumi request WAS
 *     spent — `spendWork(budget, 1)` — while the ledger never saw the work
 *     (zero distinct slots) and no egress request ever left. Undercounting
 *     this to zero made a failed launch batch report the no-op shape
 *     `{ attempted: 0, ... }`, indistinguishable from a slot that never ran;
 *   - denial at the boundary: the subject request still happened, so the
 *     request dimension charges it (`spendRequests`), but the work dimension
 *     does NOT — `exhausted` is the resumable stop, and a stopped work is
 *     owed back to the run, never an attempt it must not retry. The charge
 *     cannot throw: the admission gate at the work's start already proved
 *     two requests fit, so one more never overshoots;
 *   - admission: the work is committed to its fetch — `spendWork(budget, 2)`,
 *     one work plus both requests, exactly as before.
 *
 * A reservation that THROWS propagates (the claim-owning paths release on
 * the same condition).
 */
async function fetchSources(bangumiId: string, upstream: UpstreamAccess, budget?: Budget): Promise<FetchResult> {
  const subject = await fetchBangumiSubject(bangumiId, { signal: upstream.signal, retry: upstream.retry }).then(
    (value) => ({ ok: true as const, subject: value }),
    (reason: unknown) => failedResult("bangumi", reason, ["bangumi"]),
  );
  if (!subject.ok) {
    if (budget !== undefined) spendWork(budget, 1);
    return subject;
  }
  if (upstream.reserveWork !== undefined && (await upstream.reserveWork(bangumiId)) === "denied") {
    if (budget !== undefined) spendRequests(budget, 1);
    return { ok: false, denied: true };
  }
  if (budget !== undefined) spendWork(budget, 2);
  const points = await fetchAnitabiPoints(bangumiId, upstream).then(
    (value) => ({ ok: true as const, points: value }),
    (reason: unknown) => failedResult("anitabi", reason, ["bangumi", "anitabi"]),
  );
  if (!points.ok) return points;
  return { ok: true, subject: subject.subject, points: points.points };
}

/** A fetch-failure result carrying the source + a stable reason string. */
function failedResult(
  source: RunSource,
  reason: unknown,
  attempted: readonly RunSource[],
): Extract<FetchResult, { ok: false }> {
  return { ok: false, source, attempted, reason: reason instanceof Error ? reason.message : String(reason) };
}

/** Persist the raw payloads and their history rows. */
async function writeRaw(
  query: CatalogPrisma,
  runId: string,
  bangumiId: string,
  fetched: OkFetch,
): Promise<void> {
  await saveRawBangumi(query, bangumiId, fetched.subject);
  await saveRawAnitabi(query, bangumiId, fetched.points);
  await appendRawHistory(query, { workId: bangumiId, source: "bangumi", payload: fetched.subject, runId });
  await appendRawHistory(query, { workId: bangumiId, source: "anitabi", payload: fetched.points, runId });
}

/**
 * Enrich + publish the work; a failure becomes a pipeline failure.
 *
 * A publish that stored nothing is one of those failures, and it says how many
 * points the upstream sent: recording it as ingested would mark the work
 * published for this run, so the day's own retry would skip it, while the
 * reader sees an empty work. The count travels on as `noCoordinates` because
 * the run's alarm speaks once for the whole batch (./run-alarm).
 */
async function publish(query: CatalogPrisma, bangumiId: string, listed: number): Promise<RunWorkOutcome> {
  try {
    const enriched = await enrichWork(query, bangumiId);
    if (enriched.pointCount === 0) {
      return { outcome: "pipelineFailed", stage: "enrich", reason: noCoordinatesCause(listed), noCoordinates: listed };
    }
    return { outcome: "ingested" };
  } catch (err) {
    return { outcome: "pipelineFailed", stage: "enrich", reason: message(err) };
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
