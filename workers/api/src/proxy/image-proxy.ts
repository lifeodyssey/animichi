import { isPointImageId, parseAnitabiImagePlan, POINT_IMAGE_PREFIX, type AnitabiImagePlan } from "@animichi/contract/anitabi-display";
import type { Env, WorkerExecutionContext } from "../env.ts";
import { gatewayRejection, methodNotAllowed } from "../gateway/responses.ts";
import { cacheWrite } from "./cache-write.ts";
import { DOCS_NAMESPACE, docsAssetResponse, resolveDocsAsset } from "./docs-assets.ts";
import { ASSET_ARM_METHODS, methodGate, type CacheMissHook } from "./private-r2-object.ts";

const IMAGE_PREFIX = "/img/";
const CATALOG_IMAGE_TIMEOUT_MS = 12_000;
const POINT_CACHE_SECONDS = 300;
const POINT_CACHE_CONTROL = `public, max-age=${String(POINT_CACHE_SECONDS)}, s-maxage=${String(POINT_CACHE_SECONDS)}`;
const RASTER_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);
const PASSTHROUGH_HEADERS = ["ETag", "Last-Modified", "Content-Length"] as const;

type ImageBindings = Pick<Env, "CATALOG" | "DOCS_ASSETS">;
type PointImage = Readonly<{ pointId: string; plan: AnitabiImagePlan }>;

/** The router keeps differently spelled docs namespaces on its own 404 path. */
export function isDocsNameVariant(path: string): boolean {
  const segment = path.slice(IMAGE_PREFIX.length).split("/", 1)[0] ?? "";
  try {
    return segment !== DOCS_NAMESPACE && decodeURIComponent(segment).toLowerCase() === DOCS_NAMESPACE;
  } catch {
    return false;
  }
}

function refusedPath(): Response {
  return gatewayRejection("image_path_invalid", 400, "The image path is not one this proxy serves.");
}

/** Match the literal URL. Neither a second decoder nor another query parameter
 * may change what the catalog sees or which entry an image read can hit. */
function pointImage(url: URL): PointImage | Response {
  if (!url.pathname.startsWith(POINT_IMAGE_PREFIX)) return refusedPath();
  const pointId = url.pathname.slice(POINT_IMAGE_PREFIX.length);
  if (!isPointImageId(pointId)) return refusedPath();
  const plan = parseAnitabiImagePlan(url.searchParams.get("plan"));
  if (!plan || url.search !== `?plan=${plan}`) {
    return gatewayRejection("image_plan_required", 400, "Public image requests must include a documented size plan.");
  }
  return { pointId, plan };
}

export async function handleImageProxy(
  request: Request, ctx: WorkerExecutionContext, env: ImageBindings, onCacheMiss: CacheMissHook,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.slice(IMAGE_PREFIX.length);
  if (path.includes("..")) return refusedPath();
  const docs = resolveDocsAsset(path);
  if (docs.kind === "refused") return refusedPath();
  if (docs.kind === "asset") return docsAssetResponse(request, docs.asset, env.DOCS_ASSETS, ctx, onCacheMiss);
  const gated = methodGate(request, POINT_CACHE_CONTROL, () => methodNotAllowed(ASSET_ARM_METHODS));
  const image = gated ?? pointImage(url);
  if (image instanceof Response) return image;
  return readPointImage({ request, ctx, catalog: env.CATALOG, onCacheMiss, image, origin: url.origin });
}

interface PointRead {
  request: Request;
  ctx: WorkerExecutionContext;
  catalog: Env["CATALOG"];
  onCacheMiss: CacheMissHook;
  image: PointImage;
  origin: string;
}

/** No key under /img/ is safe to reuse. The old proxy could fill arbitrary
 * paths there. HEAD reads the same GET entry and router.ts drops its body. */
function cacheKey({ origin, image }: PointRead): Request {
  return new Request(`${origin}/.cache/v2/points/${image.pointId}?plan=${image.plan}`);
}

async function readPointImage(read: PointRead): Promise<Response> {
  const key = cacheKey(read);
  const hit = await cachedPhoto(key, read.request.headers.get("Range"));
  if (hit) return hit;
  const refused = await read.onCacheMiss();
  if (refused) return refused;
  return catalogPhoto(read, key);
}

async function cachedPhoto(key: Request, range: string | null): Promise<Response | null> {
  const lookup = range ? new Request(key, { headers: { Range: range } }) : key;
  const hit = await caches.default.match(lookup);
  if (!hit) return null;
  const type = rasterType(hit);
  const statusOk = hit.status === 200 || (hit.status === 206 && range && hit.headers.has("Content-Range"));
  if (statusOk && type && cacheable(hit)) return framedPhoto(hit, type, POINT_CACHE_CONTROL);
  await cancelBody(hit);
  return null;
}

async function fetchPhoto({ image, request, catalog }: PointRead): Promise<Response | null> {
  const url = `https://catalog.internal/catalog/img/${image.pointId}?plan=${image.plan}`;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(CATALOG_IMAGE_TIMEOUT_MS)]);
  try {
    return await catalog.fetch(new Request(url, { redirect: "manual", signal }));
  } catch {
    return null;
  }
}

async function catalogPhoto(read: PointRead, key: Request): Promise<Response> {
  const photo = await fetchPhoto(read);
  if (!photo?.body || photo.status !== 200 || photo.headers.get("Content-Length") === "0") {
    return upstreamError(photo);
  }
  const type = rasterType(photo);
  if (!type) return upstreamError(photo, "The image origin returned an unsupported media type.");
  if (!cacheable(photo)) return framedPhoto(photo, type, "no-store");
  const response = framedPhoto(photo, type, POINT_CACHE_CONTROL);
  cacheWrite(read.ctx, caches.default.put(key, response.clone()), "edge_image_cache_write_failed");
  return response;
}

/** Catalog validates the raster bytes. Its fallback PNG is also 200, but
 * never carries the explicit public caching policy of a successful pull. */
function cacheable(photo: Response): boolean {
  const policy = photo.headers.get("Cache-Control")?.toLowerCase().split(",").map((part) => part.trim());
  return !!photo.body && !!policy?.includes("public") && policy.every((part) =>
    part === "public" || /^(?:s-maxage|max-age)=[1-9]\d*$/.test(part));
}

function rasterType(photo: Response): string | null {
  const type = photo.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  return type && RASTER_IMAGE_TYPES.has(type) ? type : null;
}

function copyEntityHeaders(photo: Response, headers: Headers): void {
  for (const name of PASSTHROUGH_HEADERS) {
    const value = photo.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const range = photo.headers.get("Content-Range");
  if (photo.status === 206 && range) headers.set("Content-Range", range);
}

function framedPhoto(photo: Response, type: string, cacheControl: string): Response {
  const headers = new Headers({
    "Content-Type": type, "Cache-Control": cacheControl, "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox",
  });
  copyEntityHeaders(photo, headers);
  return new Response(photo.body, { status: photo.status, headers });
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

async function upstreamError(photo: Response | null, message = "The image origin returned an invalid response."): Promise<Response> {
  if (photo) await cancelBody(photo);
  const missing = photo?.status === 404 || photo?.status === 410;
  const response = missing
    ? gatewayRejection("image_not_found", 404, "The requested image was not found.")
    : gatewayRejection("image_upstream_error", 502, message);
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Cache-Control", "no-store");
  return response;
}
