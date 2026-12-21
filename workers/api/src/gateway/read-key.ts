/** The platform-supplied connecting IP, trimmed to undefined when absent. */
export function clientIpOf(request: Request): string | undefined {
  const ip = request.headers.get("CF-Connecting-IP");
  return ip !== null && ip.length > 0 ? ip : undefined;
}

/** Coarse key for a credential-free public read: the connecting IP when the
 * platform supplies it (best-effort identity isolation on the native damper),
 * else a shared literal so the damper still counts per-request. */
export function publicReadKey(request: Request): string {
  const ip = clientIpOf(request);
  return ip === undefined ? "public-read" : `ip:${ip}`;
}

/** The image proxy's cache-miss meter key, deliberately in its OWN `img:`
 * family so thumbnails never share the `ip:<ip>` 60/60s bucket the catalog
 * reads, anonymous verification and anonymous conversation reads ride on: a
 * browsing burst can exhaust the image quota without starving any of those,
 * and vice versa. Only cache MISSES are metered — the edge cache hit serves
 * every caller without touching the damper. The no-address fallback is its
 * own shared literal for the same reason the family exists. */
export function imageReadKey(request: Request): string {
  const ip = clientIpOf(request);
  return ip === undefined ? "img:no-ip" : `img:ip:${ip}`;
}
