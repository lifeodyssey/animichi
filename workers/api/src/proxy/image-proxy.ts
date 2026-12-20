import {
  ANITABI_USER_AGENT,
  parseAnitabiImagePlan,
  withAnitabiImagePlan,
  type AnitabiImagePlan,
} from "@animichi/contract/anitabi-display";
import type { WorkerExecutionContext } from "../env.ts";
import { gatewayRejection, methodNotAllowed } from "../gateway/responses.ts";
import { cacheWrite } from "./cache-write.ts";
import { DOCS_NAMESPACE, docsAssetResponse, resolveDocsAsset } from "./docs-assets.ts";
import { IMAGE_CACHE_CONTROL } from "./image-cache-control.ts";
import { ASSET_ARM_METHODS, methodGate, type CacheMissHook, type R2ObjectBucket } from "./private-r2-object.ts";

const IMAGE_PREFIX = "/img/";
const ENCODED_SEPARATOR = /%2f|%5c/i;
const RASTER_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);
const PASSTHROUGH_HEADERS = ["ETag", "Last-Modified", "Content-Length"] as const;

/** A path the proxy refuses (empty or traversal), in the shared edge envelope
 * (EG-05) rather than the plain text it used to answer. */
function refusedPath(): Response {
  return gatewayRejection("image_path_invalid", 400, "The image path is not one this proxy serves.");
}

function percentDecoded(path: string): string | null {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

/** A path that names a separator or a traversal — what a traversal looks like
 * to the decoder that will read it. A bare `.`/`..` segment is not tested
 * separately: the runtime resolves the dot segments of the request line before
 * this reads it, so a `..` that survives is the substring case here (which is
 * why `/img/a..b.png` is refused), and a lone `.` cannot survive at all. */
function namesTraversal(imagePath: string): boolean {
  if (ENCODED_SEPARATOR.test(imagePath) || imagePath.includes("\\") || imagePath.includes("..")) return true;
  return imagePath.split("/").some((segment) => segment.length === 0);
}

/** The path a source is asked for, or `null` when it is not one a source may be
 * asked for. The origin arm splices this path into a URL, so it has to mean the
 * same thing to the next decoder — ours, an HTTP cache's, or the origin's — as
 * it does here: an escape that could still become a separator or a `..`
 * segment is refused before routing, and a second encoding level with it. The
 * runtime has already resolved the dot segments of the request line itself, so
 * this is the last boundary at which the path is still ours to judge. */
export function imagePathOf(request: Request): string | null {
  const pathname = new URL(request.url).pathname;
  if (!pathname.startsWith(IMAGE_PREFIX)) return null;
  const imagePath = pathname.slice(IMAGE_PREFIX.length);
  const decoded = percentDecoded(imagePath);
  if (imagePath.length === 0 || decoded === null) return null;
  return namesTraversal(imagePath) || namesTraversal(decoded) || decoded.includes("%") ? null : imagePath;
}

/** The first segment of a routed `/img/` path as the request spells it: up to
 * the first literal `/`, so an encoded `%2F` stays inside the segment. */
function firstSegment(path: string): string {
  return path.slice(IMAGE_PREFIX.length).split("/", 1)[0] ?? "";
}

/** Whether a routed `/img/` path names the private docs namespace other than as
 * written: its first segment, percent-decoded once by the boundary's own
 * decoder, is `docs` in any case, while the segment as written is not `docs`.
 * The gateway routes no such path (`route-table.ts`). A first segment that does
 * not decode is not a variant, so the boundary refuses it, and nothing here
 * throws. Only the first segment is decoded: a later segment that does not
 * decode leaves a variant a variant. */
export function isDocsNameVariant(path: string): boolean {
  const segment = firstSegment(path);
  const decoded = percentDecoded(segment);
  if (decoded === null) return false;
  return decoded.toLowerCase() === DOCS_NAMESPACE && segment !== DOCS_NAMESPACE;
}

function refusedFullResolution(): Response {
  return gatewayRejection("image_plan_required", 400, "Public image requests must include a documented size plan.");
}

function rasterContentType(raw: string | null): string | null {
  if (!raw) return null;
  const semicolon = raw.indexOf(";");
  const mediaType = (semicolon === -1 ? raw : raw.slice(0, semicolon)).trim().toLowerCase();
  return RASTER_IMAGE_TYPES.has(mediaType) ? mediaType : null;
}

async function cancelUpstreamBody(upstream: Response): Promise<void> {
  await upstream.body?.cancel().catch(() => undefined);
}

function imageRejection(code: string, status: number, message: string): Response {
  const response = gatewayRejection(code, status, message);
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}

function imageHeaders(upstream: Response, contentType: string): Headers {
  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": IMAGE_CACHE_CONTROL,
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox",
  });
  for (const name of PASSTHROUGH_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
}

async function fetchImage(imagePath: string, plan: AnitabiImagePlan): Promise<Response> {
  const url = withAnitabiImagePlan(`https://image.anitabi.cn/${imagePath}`, plan);
  return fetch(url, { headers: { "User-Agent": ANITABI_USER_AGENT }, redirect: "manual" });
}

async function upstreamError(upstream: Response): Promise<Response> {
  await cancelUpstreamBody(upstream);
  if (upstream.status === 404 || upstream.status === 410) {
    return imageRejection("image_not_found", 404, "The requested image was not found.");
  }
  return imageRejection("image_upstream_error", 502, "The image origin returned an invalid response.");
}

async function cacheableResponse(upstream: Response): Promise<Response> {
  const contentType = rasterContentType(upstream.headers.get("Content-Type"));
  if (contentType === null) {
    await cancelUpstreamBody(upstream);
    return imageRejection("image_upstream_error", 502, "The image origin returned an unsupported media type.");
  }
  return new Response(upstream.body, { status: 200, headers: imageHeaders(upstream, contentType) });
}

async function imageResponse(imagePath: string, request: Request): Promise<Response> {
  const plan = parseAnitabiImagePlan(new URL(request.url).searchParams.get("plan"));
  if (plan === null) return refusedFullResolution();
  const upstream = await fetchImage(imagePath, plan);
  return upstream.ok ? await cacheableResponse(upstream) : await upstreamError(upstream);
}

/** Which source owns this path: the private docs-asset bucket, or the Anitabi
 * origin. A path inside the reserved namespace that is not an approved asset is
 * refused here — it is never a reason to consult the origin. */
function sourceResponse(
  request: Request, imagePath: string, docsAssets: R2ObjectBucket | undefined, ctx: WorkerExecutionContext,
  onCacheMiss?: CacheMissHook,
): Promise<Response> {
  const docs = resolveDocsAsset(imagePath);
  if (docs.kind === "refused") return Promise.resolve(refusedPath());
  if (docs.kind === "asset") return docsAssetResponse(request, docs.asset, docsAssets, ctx, onCacheMiss);
  return proxiedImageResponse(request, imagePath, ctx, onCacheMiss);
}

/** Image proxy + cache. `/img/<path>` is served from one of two sources: an
 * approved documentation asset, read from its own private R2 bucket (#1650),
 * or `image.anitabi.cn` (ported from entry.js), which answers GET, HEAD and
 * OPTIONS only. */
export async function handleImageProxy(
  request: Request, ctx: WorkerExecutionContext, docsAssets?: R2ObjectBucket, onCacheMiss?: CacheMissHook,
): Promise<Response> {
  const imagePath = imagePathOf(request);
  return imagePath === null ? refusedPath() : sourceResponse(request, imagePath, docsAssets, ctx, onCacheMiss);
}

/** What the origin arm answers a method it does not serve: the shared 405,
 * naming the methods it does. */
function refusedMethod(): Response {
  return methodNotAllowed(ASSET_ARM_METHODS);
}

/** The Anitabi origin arm: its method gate, the asset arms' own, in front of
 * its cache, and its cache in front of the origin. An OPTIONS is answered with
 * the preflight the private asset arms answer, and never reaches the origin. */
async function proxiedImageResponse(
  request: Request, imagePath: string, ctx: WorkerExecutionContext, onCacheMiss?: CacheMissHook,
): Promise<Response> {
  const gated = methodGate(request, IMAGE_CACHE_CONTROL, refusedMethod);
  if (gated) return gated;
  const cacheKey = new Request(request.url, request);
  const cache: Cache = caches.default;
  const cached: Response | undefined = await cache.match(cacheKey);
  if (cached) return cached;
  if (onCacheMiss !== undefined) {
    const refused = await onCacheMiss();
    if (refused !== null) return refused;
  }
  const response = await imageResponse(imagePath, request);
  if (response.ok) cacheWrite(ctx, cache.put(cacheKey, response.clone()), "edge_image_cache_write_failed");
  return response;
}
