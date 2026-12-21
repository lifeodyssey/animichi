/**
 * Guest capability token boundary for the v2 guest edge surface. A guest
 * client generates one random token; the edge stores only its SHA-256 digest
 * and compares in constant time, so the capability cannot be replayed from
 * stored state and a wrong token reveals nothing through timing.
 */

export const GUEST_TOKEN_HEADER = "X-Animichi-Guest-Token";

export interface V2GuestAccess {
  readonly tokenDigest: string | undefined;
  readonly userId: string | undefined;
}

export type V2AccessDecision = "allowed" | "unauthenticated" | "forbidden";

export async function guestTokenDigestOf(request: Request): Promise<string | undefined> {
  const raw = request.headers.get(GUEST_TOKEN_HEADER);
  if (raw === null) return undefined;
  return await digestGuestToken(raw);
}

export async function digestGuestToken(token: string): Promise<string | undefined> {
  const trimmed = token.trim();
  if (trimmed === "") return undefined;
  const bytes = new TextEncoder().encode(trimmed);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return hex(new Uint8Array(digest));
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** Compare two token digests without short-circuiting on the first mismatch. */
export function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  let diff = leftBytes.length ^ rightBytes.length;
  const length = Math.max(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    diff |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }
  return diff === 0;
}

/** A first write requires a credential: a guest token, or an authenticated user. */
export function authorizeFirst(access: V2GuestAccess): V2AccessDecision {
  if (access.tokenDigest === undefined && access.userId === undefined) return "unauthenticated";
  return "allowed";
}

export function authorizeOwner(
  owner: { readonly tokenDigest: string | undefined; readonly userId: string | undefined },
  access: V2GuestAccess,
): V2AccessDecision {
  if (access.userId !== undefined && owner.userId !== undefined && access.userId !== owner.userId) return "forbidden";
  if (access.tokenDigest !== undefined && owner.tokenDigest !== undefined && constantTimeEqual(access.tokenDigest, owner.tokenDigest)) {
    return "allowed";
  }
  if (access.userId !== undefined && owner.userId !== undefined && access.userId === owner.userId) return "allowed";
  return "forbidden";
}
