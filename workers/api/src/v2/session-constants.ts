/** Shared constants for the EdgeGuard-backed v2 Session shard. */

export const V2_SESSION_PATH = "/v2-session";
export const V2_SESSION_ORIGIN = "https://edge-guard";

export function v2SessionShardName(sessionId: string): string {
  return `v2-session:${sessionId}`;
}
