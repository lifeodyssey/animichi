/**
 * Raster media-type policy and HTTP response construction for point photos
 * (`src/media/img.ts`).
 */

const CACHE_CONTROL = "public, max-age=604800, s-maxage=2592000";
const RASTER_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

/** Normalize a Content-Type header to its base media type if it is an allowed raster image. */
export function rasterContentType(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const semicolon = raw.indexOf(";");
  const mediaType = (semicolon === -1 ? raw : raw.slice(0, semicolon)).trim().toLowerCase();
  return RASTER_IMAGE_TYPES.has(mediaType) ? mediaType : null;
}

/** Release a rejected response body stream so Worker connections are not leaked. */
export async function cancelBody(body: { cancel(): Promise<unknown> } | null | undefined): Promise<void> {
  await body?.cancel().catch(() => undefined);
}

/** Static 502 error response for rejected or failed upstream pulls. */
export function upstreamFailureResponse(): Response {
  return new Response("Upstream error", {
    status: 502,
    headers: { "X-Content-Type-Options": "nosniff" },
  });
}

/** An edge-cacheable image Response for the given bytes. */
export function imageResponse(body: ArrayBuffer, contentType: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    },
  });
}

/** Tombstone fallback: a known 404 so callers can swap a placeholder client-side. */
export function tombstone(): Response {
  return new Response("image unavailable", {
    status: 404,
    headers: { "Cache-Control": CACHE_CONTROL },
  });
}
