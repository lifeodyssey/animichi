/** A transparent one-pixel PNG. Each response owns its own bytes. */
const PLACEHOLDER_PNG = [
  137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,6,0,0,0,31,21,196,
  137,0,0,0,9,112,72,89,115,0,0,3,232,0,0,3,232,1,181,123,82,107,0,0,0,13,73,68,65,
  84,8,153,99,96,96,96,96,0,0,0,5,0,1,135,161,78,212,0,0,0,0,73,69,78,68,174,66,96,130,
];

const BROWSER_CACHE_SECONDS = 604_800;
const SHARED_CACHE_SECONDS = 2_592_000;
const CACHE_CONTROL = `public, max-age=${String(BROWSER_CACHE_SECONDS)}, s-maxage=${String(SHARED_CACHE_SECONDS)}`;

export function placeholder(): Response {
  return imageResponse({ body: new Uint8Array(PLACEHOLDER_PNG).buffer, contentType: "image/png" }, "no-store");
}

export interface Photo {
  body: ArrayBuffer;
  contentType: string;
}

export function imageResponse(photo: Photo, cache = CACHE_CONTROL): Response {
  return new Response(photo.body, {
    headers: {
      "Content-Type": photo.contentType,
      "Cache-Control": cache,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    },
  });
}
