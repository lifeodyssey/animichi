/** Coarse key for a credential-free public read: the connecting IP when the
 * platform supplies it (best-effort identity isolation on the native damper),
 * else a shared literal so the damper still counts per-request. */
export function publicReadKey(request: Request): string {
  const ip = request.headers.get("CF-Connecting-IP");
  return ip && ip.length > 0 ? `ip:${ip}` : "public-read";
}

/** Scope a public read key to a specific surface (e.g. `img` or `turnstile`) so
 * bursts on one surface cannot exhaust another surface's coarse rate-limit bucket. */
export function scopedPublicReadKey(scope: string, request: Request): string {
  return `${scope}:${publicReadKey(request)}`;
}
