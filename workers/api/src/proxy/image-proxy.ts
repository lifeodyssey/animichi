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
import { ASSET_ARM_METHODS, methodGate, type R2ObjectBucket } from "./private-r2-object.ts";

const IMAGE_PREFIX = "/img/";
const ENCODED_SEPARATOR = /%2f|%5c/i;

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
function imagePathOf(request: Request): string | null {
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

const UPSTREAM_TIMEOUT_MS = 10_000;
const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
]);
const IMAGE_SANDBOX_CSP = "default-src 'none'; sandbox";

export type ImageMissGuard = () => Promise<Response | null>;

function refusedFullResolution(): Response {
  return gatewayRejection("image_plan_required", 400, "Public image requests must include a documented size plan.");
}

function normalizedContentType(headerValue: string | null): string {
  return (headerValue ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function isRedirectResponse(upstream: Response): boolean {
  const responseType: string = upstream.type;
  return responseType === "opaqueredirect" || (upstream.status >= 300 && upstream.status < 400);
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function discardBody(response: Response): void {
  void response.body?.cancel();
}

async function fetchImage(imagePath: string, plan: AnitabiImagePlan): Promise<Response> {
  const url = withAnitabiImagePlan(`https://image.anitabi.cn/${imagePath}`, plan);
  return fetch(url, {
    headers: { "User-Agent": ANITABI_USER_AGENT },
    redirect: "manual",
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
}

function upstreamFailure(upstream: Response): Response {
  discardBody(upstream);
  if (isRedirectResponse(upstream)) {
    return gatewayRejection("image_upstream_redirect", 502, "Upstream image redirect rejected.");
  }
  return gatewayRejection("image_upstream_error", 502, "Upstream image request failed.");
}

function cacheableResponse(upstream: Response, contentType: string): Response {
  const headers = new Headers(upstream.headers);
  headers.set("Content-Type", contentType);
  headers.set("Cache-Control", IMAGE_CACHE_CONTROL);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", IMAGE_SANDBOX_CSP);
  headers.delete("Set-Cookie");
  return new Response(upstream.body, { status: 200, headers });
}

function validatedUpstreamResponse(upstream: Response): Response {
  if (!upstream.ok || isRedirectResponse(upstream)) return upstreamFailure(upstream);
  const contentType = normalizedContentType(upstream.headers.get("Content-Type"));
  if (!ALLOWED_IMAGE_TYPES.has(contentType)) {
    discardBody(upstream);
    return gatewayRejection("image_content_type_invalid", 502, "Upstream returned an unsupported image content type.");
  }
  return cacheableResponse(upstream, contentType);
}

async function fetchValidatedImage(imagePath: string, plan: AnitabiImagePlan): Promise<Response> {
  try {
    return validatedUpstreamResponse(await fetchImage(imagePath, plan));
  } catch (error) {
    if (isTimeoutError(error)) return gatewayRejection("image_upstream_timeout", 504, "Upstream image request timed out.");
    return gatewayRejection("image_upstream_error", 502, "Upstream image request failed.");
  }
}

/** Which source owns this path: the private docs-asset bucket, or the Anitabi
 * origin. A path inside the reserved namespace that is not an approved asset is
 * refused here — it is never a reason to consult the origin. */
function sourceResponse(
  request: Request,
  imagePath: string,
  docsAssets: R2ObjectBucket | undefined,
  ctx: WorkerExecutionContext,
  guardMiss?: ImageMissGuard,
): Promise<Response> {
  const docs = resolveDocsAsset(imagePath);
  if (docs.kind === "refused") return Promise.resolve(refusedPath());
  if (docs.kind === "asset") return docsAssetResponse(request, docs.asset, docsAssets, ctx);
  return proxiedImageResponse(request, imagePath, ctx, guardMiss);
}

/** Image proxy + cache. `/img/<path>` is served from one of two sources: an
 * approved documentation asset, read from its own private R2 bucket (#1650),
 * or `image.anitabi.cn` (ported from entry.js), which answers GET, HEAD and
 * OPTIONS only. */
export async function handleImageProxy(
  request: Request,
  ctx: WorkerExecutionContext,
  docsAssets?: R2ObjectBucket,
  guardMiss?: ImageMissGuard,
): Promise<Response> {
  const imagePath = imagePathOf(request);
  return imagePath === null ? refusedPath() : sourceResponse(request, imagePath, docsAssets, ctx, guardMiss);
}

/** What the origin arm answers a method it does not serve: the shared 405,
 * naming the methods it does. */
function refusedMethod(): Response {
  return methodNotAllowed(ASSET_ARM_METHODS);
}

function hardenedCachedResponse(cached: Response): Response | null {
  const contentType = normalizedContentType(cached.headers.get("Content-Type"));
  if (!ALLOWED_IMAGE_TYPES.has(contentType)) {
    discardBody(cached);
    return null;
  }
  const headers = new Headers(cached.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", IMAGE_SANDBOX_CSP);
  return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
}

async function fetchAndCacheImage(
  cache: Cache, cacheKey: Request, imagePath: string, plan: AnitabiImagePlan,
  ctx: WorkerExecutionContext, guardMiss?: ImageMissGuard,
): Promise<Response> {
  const limited = guardMiss ? await guardMiss() : null;
  if (limited !== null) return limited;
  const response = await fetchValidatedImage(imagePath, plan);
  if (response.ok) cacheWrite(ctx, cache.put(cacheKey, response.clone()), "edge_image_cache_write_failed");
  return response;
}

/** The Anitabi origin arm: its method gate, plan validation, edge cache,
 * cache-miss rate limiter, and hardened origin fetch. */
async function proxiedImageResponse(
  request: Request, imagePath: string, ctx: WorkerExecutionContext, guardMiss?: ImageMissGuard,
): Promise<Response> {
  const gated = methodGate(request, IMAGE_CACHE_CONTROL, refusedMethod);
  if (gated) return gated;
  const plan = parseAnitabiImagePlan(new URL(request.url).searchParams.get("plan"));
  if (plan === null) return refusedFullResolution();
  const cacheKey = new Request(request.url, request);
  const cache: Cache = caches.default;
  const cached: Response | undefined = await cache.match(cacheKey);
  const hit = cached ? hardenedCachedResponse(cached) : null;
  return hit ?? fetchAndCacheImage(cache, cacheKey, imagePath, plan, ctx, guardMiss);
}
