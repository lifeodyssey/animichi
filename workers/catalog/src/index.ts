import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono, type Context } from "hono";
import { SmartCoercionPlugin } from "@orpc/json-schema";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { unexpectedPublicCatalogQueryParam } from "@animichi/contract/public-catalog";
import { REQUEST_ID_HEADER, acceptedRequestId } from "@animichi/contract/internal-binding";
import { GetProcedureCoercion } from "./get-procedure-coercion";
import { connectedCatalogRouter } from "./request-connection";
import { catalogIngestBangumi } from "./ingest/ingest-bangumi";
import type { IngestResult } from "./ingest/ingest-bangumi";
import { serveImage } from "./media/img";
import { placeholder } from "./media/image-response";
import { parseAnitabiImagePlan } from "@animichi/contract/anitabi-display";
import { mountSnapshotRoutes } from "./adapters/inbound/http/snapshot";
import { r2SnapshotSource, type SnapshotReadService, type SnapshotSource } from "./import/snapshot-source";
import { r2ObjectStore, type ObjectStore } from "./publish/object-store";
import { mountAdminRoutes, type AdminConnection } from "./import/admin-routes";
import { connectionString } from "./db/connections";
import { prismaAccess } from "./db/prisma-first-use";
import { createScheduledHandler } from "./scheduled/ingest-schedule";
import { LAUNCH_RELEASE_MODE, launchBlocksManualIngest, type CatalogReleaseMode } from "./scheduled/launch-catalog";
import { runtimeEnvironment } from "./operational-config";
import { mediaTelemetry, telemetryEnvironment } from "./media/telemetry";
import { distinctReservation } from "./ingest/daily-distinct";
import { egressSigningKeyFromEnv } from "./ingest/anitabi-egress";
import { segmentTimer, serverTiming } from "./server-timing";
import { handleGuestItineraryV2, type GuestItineraryV2Connection } from "./adapters/inbound/http/v2-itinerary";
import { pointsForRoute } from "./adapters/outbound/route-points";

export interface Env {
  ENVIRONMENT?: string;
  /** Neon Postgres connection string used by the current catalog deployment. */
  DATABASE_URL?: string | SecretsStoreSecret;
  /** R2 bucket for lazy-cached pilgrimage point photos (see media/img.ts). */
  MEDIA_BUCKET?: R2Bucket;
  /** R2 bucket for immutable public catalog snapshots (issue #1012, see publish/). */
  SNAPSHOT_BUCKET?: R2Bucket;
  /**
   * Operational secret guarding POST /catalog/snapshot/rollback: 503 while unset,
   * 401 when a request's token is missing or wrong. A plain string (tests/local
   * dev) or a Secrets Store binding, resolved as CATALOG_ADMIN_TOKEN is.
   */
  SNAPSHOT_ADMIN_TOKEN?: string | SecretsStoreSecret;
  /**
   * Private read-only binding to PRODUCTION's catalog Worker (staging import, AC2).
   * The wrangler binding MUST pin `entrypoint = "SnapshotReadEntrypoint"` (asserted by
   * test/wrangler-private.worker.test.ts): without it the service binding is a plain
   * fetch/scheduled Fetcher with no currentManifest()/readObject(), and the staging
   * daily import would throw at runtime.
   */
  PROD_SNAPSHOT?: SnapshotReadService;
  /**
   * Operational secret guarding POST /catalog/admin/* commands (AC5): 401 while
   * unset, and when a request's token is missing or wrong. Provisioned by the
   * infra/database-access Pulumi stack as a
   * Secrets Store binding (system-health-audit 2026-08-26 §2.4, #1217); the
   * plain-string form remains for tests/local dev, same as DATABASE_URL above.
   */
  CATALOG_ADMIN_TOKEN?: string | SecretsStoreSecret;
  /**
   * Shared signing key for the anitabi egress service (#1792). Signs requests;
   * the key never crosses the wire. Fail closed: anitabi fetches refuse when absent.
   *
   * There is deliberately no egress-address binding to go with it: the
   * service's address is the committed constant in `./ingest/anitabi-egress`,
   * and a configurable base would be a destination parameter — the one thing
   * #1792 forbids anywhere on this path.
   */
  INGEST_SIGNING_KEY?: string | SecretsStoreSecret;
}

const app = new Hono<{ Bindings: Env }>();

/** Resolve the admin command's connection from the env, else null (503, fail-closed). */
async function adminConnectionResolver(env: Env): Promise<AdminConnection | null> {
  const connStr = await connectionString(env);
  if (!connStr) return null;
  return { connStr };
}

/** Resolve the admin command snapshot store (full ingest mirrors the cron publish). */
function adminStoreResolver(env: Env): ObjectStore | null {
  const bucket = env.SNAPSHOT_BUCKET;
  return bucket === undefined ? null : r2ObjectStore(bucket);
}

mountSnapshotRoutes(app);
mountAdminRoutes(app, { resolveDb: adminConnectionResolver, resolveStore: adminStoreResolver });

app.get("/healthz", (c) =>
  c.json({ status: "ok", service: "catalog", env: c.env.ENVIRONMENT ?? "unknown" }),
);

// Public catalog reads are anonymous and change only on republish: the header lets
// a browser keep them 5 min and a shared cache 1 h, and none sits in front today.
// Runs before the /catalog/* oRPC handler, tagging its response on the way back out.
//
// Only the parameters the route's own contract declares get through (`limit` on
// the popularity ranking); the rest answer 400 here, before any handler or
// database work, so the cache key stays the route's own bounded query surface
// rather than whatever a caller invents. The allowlist is the ONE declaration
// the edge gateway reads too (#1691).
//
// The `limit` value itself is not normalized (`?limit=8`, `?limit=08` and
// `?limit=8.0` are three URLs and three database reads), which is safe only while
// no shared cache keyed on the URL sits in front of this route; if one is ever
// added, tighten `limit` first.
const PUBLIC_CACHE_CONTROL = "public, max-age=300, s-maxage=3600";
app.use("/catalog/public/*", async (c, next) => {
  const url = new URL(c.req.url);
  if (unexpectedPublicCatalogQueryParam(url.pathname, [...url.searchParams.keys()]) !== null) {
    return c.json({ error: "unexpected query parameters" }, 400);
  }
  await next();
  if (c.res.ok) c.res.headers.set("Cache-Control", PUBLIC_CACHE_CONTROL);
});

// Staging's popular read answers `Server-Timing` (`./server-timing`). Mounted after the public guard,
// so its total is the read's own: the secret reads, the connect, the query and the answer.
app.use("/catalog/public/popular", serverTiming);

// A GET procedure's query arrives as text, so `?limit=8` would reach the contract's `z.number()`
// as a string. The official coercion types it from the procedure's input schema, for GET
// procedures only: a POST body keeps the types it was sent with (`./get-procedure-coercion`).
const apiHandler = new OpenAPIHandler(connectedCatalogRouter, {
  plugins: [new GetProcedureCoercion(new SmartCoercionPlugin({ schemaConverters: [new ZodToJsonSchemaConverter()] }))],
});

app.get("/catalog/img/:pointId", async (c) => {
  const plan = parseAnitabiImagePlan(c.req.query("plan"));
  if (plan === null) return c.json({ error: "image plan required" }, 400);
  const connStr = await connectionString(c.env);
  const bucket = c.env.MEDIA_BUCKET;
  if (!connStr || !bucket) return placeholder();
  // The image path acquires and disposes its own runtime, like `/catalog/*`
  // below: the bytes are already in memory when `serveImage` resolves, so the
  // response survives the scope that gave the connection back.
  const { acquireCatalogRuntime, catalogPrisma } = await prismaAccess();
  await using runtime = await acquireCatalogRuntime(connStr);
  const signingKey = await egressSigningKeyFromEnv(c.env).catch(() => undefined);
  return await serveImage(
    {
      query: catalogPrisma(runtime), bucket, signingKey, fetchImpl: fetch, signal: c.req.raw.signal,
      telemetry: mediaTelemetry(telemetryEnvironment(runtimeEnvironment(c.env.ENVIRONMENT))),
    },
    c.req.param("pointId"), plan,
  );
});

/** Open the v2 itinerary request's connection only after the body validates. */
async function v2ItineraryConnection(env: Env): Promise<GuestItineraryV2Connection | null> {
  const connStr = await connectionString(env);
  if (!connStr) return null;
  const { acquireCatalogRuntime, catalogPrisma } = await prismaAccess();
  const runtime = await acquireCatalogRuntime(connStr);
  return {
    port: pointsForRoute(catalogPrisma(runtime)),
    [Symbol.asyncDispose]: () => runtime[Symbol.asyncDispose](),
  };
}

app.post("/catalog/v2/itinerary", async (c) =>
  await handleGuestItineraryV2(c.req.raw, {
    connect: () => v2ItineraryConnection(c.env),
    draftId: () => crypto.randomUUID(),
  }));

app.use("/catalog/*", async (c: Context<{ Bindings: Env }, "/catalog/*">, next) => {
  const connStr = await connectionString(c.env);
  if (!connStr) {
    return c.json({ error: "catalog database not configured" }, 503);
  }
  // The request's connection opens inside oRPC once the route matched and the
  // input validated (`./request-connection`). A request that routing or input
  // validation answers (an unknown path, invalid input) never opens one; a
  // check inside a handler runs after it opens (`workers/catalog/AGENTS.md`).
  const { matched, response } = await apiHandler.handle(c.req.raw, {
    context: {
      databaseUrl: connStr,
      fetchImpl: fetch,
      // Catalog has no public host, so this header came over the API Worker's binding.
      requestId: acceptedRequestId(c.req.header(REQUEST_ID_HEADER)),
      timing: segmentTimer(c),
    },
  });
  if (matched) {
    return c.newResponse(response.body, response);
  }
  await next();
});

/**
 * The launch-mode guard the service-binding entrypoint applies; extracted so
 * the mode matrix is unit-testable without constructing the entrypoint.
 * Throws the same fail-closed refusal every other manual write gets.
 */
export function assertIngestEntrypointAllowed(environment: string | undefined, mode: CatalogReleaseMode = LAUNCH_RELEASE_MODE): void {
  if (launchBlocksManualIngest(runtimeEnvironment(environment), mode)) {
    throw new Error("manual ingest is disabled while production is in launch first-fill mode");
  }
}

/** Internal-only ingest door via Cloudflare service binding (#540). */
export class IngestEntrypoint extends WorkerEntrypoint<Env> {
  async ingestBangumi(bangumiId: string): Promise<IngestResult> {
    assertIngestEntrypointAllowed(this.env.ENVIRONMENT);
    const connStr = await connectionString(this.env);
    if (!connStr) throw new Error("catalog database not configured");
    // One runtime for this invocation, given back when the entrypoint returns
    // — the same per-request shape the `/catalog/*` boundary uses (spec §4.2).
    const { acquireCatalogRuntime, catalogPrisma } = await prismaAccess();
    await using runtime = await acquireCatalogRuntime(connStr);
    const query = catalogPrisma(runtime);
    // A manual ingest spends from the same distinct-work ledger the cron
    // passes draw on — floor 0: like the daily run itself, an explicit
    // operator ingest is counted but never starved out of the ledger.
    // The UTC day is resolved per reservation, not once here: a long-running
    // operator ingest crossing midnight charges the day its upstream calls
    // actually land in, exactly as the egress service's own ledger does.
    const reserveWork = distinctReservation(query, { reserveFloor: 0 });
    return await catalogIngestBangumi(query, await egressSigningKeyFromEnv(this.env)).ingest(bangumiId, { reserveWork });
  }
}

/**
 * Read-only snapshot service for STAGING's daily import (issue #1016, AC2).
 *
 * Reads the CURRENT deployed snapshot's manifest + objects from this Worker's
 * own SNAPSHOT_BUCKET. It exposes no write path, no production credential, and
 * no database access — staging calls it through a private service binding and
 * never holds production object-store credentials.
 */
export class SnapshotReadEntrypoint extends WorkerEntrypoint<Env> implements SnapshotReadService {
  private source(): SnapshotSource | null {
    return this.env.SNAPSHOT_BUCKET ? r2SnapshotSource(this.env.SNAPSHOT_BUCKET) : null;
  }

  async currentManifest() {
    const source = this.source();
    return source === null ? null : source.currentManifest();
  }

  async readObject(key: string) {
    const source = this.source();
    return source === null ? null : source.readObject(key);
  }
}

export default {
  fetch: app.fetch,
  scheduled: createScheduledHandler(),
} satisfies ExportedHandler<Env>;
