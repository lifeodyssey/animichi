import { catalogContract } from "@animichi/contract";
import { implement } from "@orpc/server";
import { resolveBangumi, type ResolveObserverPort } from "./application/resolve-bangumi";
import { planItinerary as planItineraryUseCase, type ItineraryObserverPort } from "./application/plan-itinerary";
import { bangumiTitleSearch } from "./adapters/outbound/bangumi-search";
import { titleAlias } from "./adapters/outbound/title-alias";
import { pointsForRoute } from "./adapters/outbound/route-points";
import { pointsByBangumiId, workPointsDb } from "./adapters/inbound/http/work-points";
import { nearby as nearbyHandler } from "./adapters/inbound/http/nearby";
import { geocode as geocodeHandler } from "./adapters/inbound/http/geocode";
import { overviewPointsDb } from "./adapters/outbound/overview-points";
import { popularBangumiDb } from "./adapters/outbound/popular-bangumi";
import { AnimeOverviewNotFoundError, getBangumiOverview } from "./application/get-bangumi-overview";
import type { CatalogPrisma } from "./db/prisma";
import { routeTooManyPoints, workNotFound } from "./adapters/inbound/http/errors";

/**
 * Per-request dependencies: what the Hono boundary in `index.ts` hands in, and the request's Prisma
 * access, which `request-connection.ts` opens once the input has passed validation.
 */
export interface CatalogContext {
  /** This request's Prisma data-plane seam (builder + runtime); see `db/prisma.ts`. */
  prisma: CatalogPrisma;
  fetchImpl?: typeof fetch;
  /** The anitabi egress signing key (#1792); anitabi fetches refuse without it. */
  egressSigningKey?: string;
  /** The gateway's request ID, for this request's lines; absent when none came. */
  requestId?: string;
  /**
   * The invocation's `waitUntil`. The first ask's whole-work run is handed to it
   * so a caller who leaves does not end the invocation before the run has given
   * its claim back (`ingest/whole-work.ts`); the answer still waits for the run.
   */
  waitUntil?: (run: Promise<unknown>) => void;
}

/**
 * Implement the shared contract value directly. Its routes, Zod validators,
 * error maps, and output schemas are the Worker boundary's source of truth.
 *
 * oRPC hands each handler the incoming request's `signal`; the two handlers
 * that call upstream bind it into the adapters they build, so a caller that
 * gives up (the edge's per-attempt timeout, a closed client) aborts the
 * upstream request in flight. Workers fire that signal on a disconnect only
 * under `enable_request_signal` (`wrangler.toml`).
 *
 * Input validation runs before every middleware, including one a router-level
 * `.use()` adds later, as oRPC's "Middlewares Order" configuration documents:
 * the boundary's connection (`request-connection.ts`) opens only for input that
 * passed.
 */
const os = implement(catalogContract)
  .$config({ initialInputValidationIndex: Number.NEGATIVE_INFINITY })
  .$context<CatalogContext>();

const resolve = os.resolve.handler(async ({ input, context, signal }) =>
  resolveBangumi(titleAlias(context.prisma), bangumiTitleSearch({ fetchImpl: context.fetchImpl, signal }), input, {
    observer: resolveObserver(context.requestId),
  }),
);

const pointsById = os.pointsByBangumiId.handler(async ({ input, context, signal }) =>
  pointsByBangumiId(workPointsDb(context.prisma, context.egressSigningKey, signal, { waitUntil: context.waitUntil }), input.bangumi_id, {
    fetchImpl: context.fetchImpl,
    egressSigningKey: context.egressSigningKey,
  }),
);

const nearby = os.nearby.handler(async ({ input, context }) =>
  nearbyHandler(context.prisma, input, context.requestId),
);

const geocode = os.geocode.handler(async ({ input, context }) =>
  geocodeHandler(context.prisma, input),
);

const MAX_ITINERARY_POINT_IDS = 500;

/** Reject itinerary inputs over the point_ids cap with the typed 400. */
function assertItineraryPointIdCap(count: number): Promise<void> {
  if (count > MAX_ITINERARY_POINT_IDS) {
    return Promise.reject(routeTooManyPoints(count, MAX_ITINERARY_POINT_IDS));
  }
  return Promise.resolve();
}

const planItinerary = os.planItinerary.handler(async ({ input, context }) => {
  await assertItineraryPointIdCap(input.point_ids.length);
  return planItineraryUseCase(pointsForRoute(context.prisma), input, {
    observer: itineraryObserver(context.requestId),
  });
});

const animeOverview = os.animeOverview.handler(async ({ input, context }) =>
  callAnimeOverview(context.prisma, input),
);

const popular = os.popular.handler(async ({ input, context }) => {
  const rows = await popularBangumiDb(context.prisma).listPopular(input.limit);
  return {
    bangumi: rows.map((row) => ({
      bangumi_id: row.id,
      title: row.title,
      title_cn: row.title_cn,
      cover_url: row.cover_url,
      city: row.city,
      points_count: row.points_count,
      rating: row.rating,
    })),
  };
});

/** Run anime overview, translating only an absent anime into the typed 404. */
async function callAnimeOverview(prisma: CatalogPrisma, input: { bangumi_id: string }) {
  try {
    return await getBangumiOverview(overviewPointsDb(prisma), input);
  } catch (err) {
    if (err instanceof AnimeOverviewNotFoundError) throw workNotFound(err.bangumiId);
    throw err;
  }
}

/** Redacted resolve observability: outcome, candidate count, source class,
 * duration and the gateway's request ID (`-` when none came). */
function resolveObserver(requestId: string | undefined): ResolveObserverPort {
  return {
    record: (o) => {
      console.info(
        `resolve outcome=${o.outcome} candidates=${String(o.candidate_count)} source=${o.source_class} duration_ms=${String(o.duration_ms)}`
        + ` request_id=${requestId ?? "-"}`,
      );
    },
  };
}

/** Redacted itinerary observability: outcome, counts, truncation, duration and
 * the gateway's request ID (`-` when none came). Never coordinates/titles. */
function itineraryObserver(requestId: string | undefined): ItineraryObserverPort {
  return {
    record: (o) => {
      console.info(
        `plan-itinerary outcome=${o.outcome} point_count=${String(o.point_count)} cluster_count=${String(o.cluster_count)} truncated=${String(o.truncated)} duration_ms=${String(o.duration_ms)}`
        + ` request_id=${requestId ?? "-"}`,
      );
    },
  };
}

export const catalogRouter = {
  resolve,
  pointsByBangumiId: pointsById,
  nearby,
  geocode,
  planItinerary,
  animeOverview,
  popular,
};
export type CatalogRouter = typeof catalogRouter;
