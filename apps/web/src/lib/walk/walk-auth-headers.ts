/**
 * The walk's bearer resolution — the one lazy boundary between the `/walk/$id`
 * composition and the auth client. The import is dynamic on purpose: a static
 * edge would drag the auth stack into the landing preload graph, and the walk
 * only needs the bearer once a signed-in sync actually leaves the device.
 *
 * Why it matters: the edge binds a check-in device's first owner row to the
 * ACCOUNT when the bearer is present, so the same signed-in account on a
 * second device syncs cleanly instead of being rejected as a stranger's
 * guest token. Signed out, the resolution is `{}` and guest-token-only
 * replay keeps working exactly as before.
 */

/** `{}` when signed out, `{ Authorization: "Bearer <jwt>" }` when signed in — lazy auth. */
export function walkAuthHeaders(): Promise<Record<string, string>> {
  return import("../auth/auth-session").then((module) => module.authHeaders());
}
