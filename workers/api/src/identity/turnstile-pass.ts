import { TURNSTILE_WINDOW_MS } from "@animichi/contract/constants";
import { firstVerifiedCookie } from "./cookie-header.ts";
import { hmacHex, SIGNATURE_PATTERN, signaturesMatch } from "./cookie-signature.ts";

const PASS_COOKIE = "turnstile_pass";
/** A whole pass value: its expiry in milliseconds, the identity it proves, a dot and its signature, with nothing after it. */
const PASS_PATTERN = new RegExp(`^(\\d+)\\.(\\w+)\\.(${SIGNATURE_PATTERN.source})$`);

interface Pass {
  readonly expiresAt: number;
  readonly identity: string;
  readonly signature: string;
}

function payload(identity: string, expiresAt: number): string {
  return `${identity}\n${String(expiresAt)}`;
}

function cookie(value: string): string {
  const maxAge = Math.floor(TURNSTILE_WINDOW_MS / 1_000);
  return `${PASS_COOKIE}=${value}; Path=/; Max-Age=${String(maxAge)}; HttpOnly; Secure; SameSite=Lax`;
}

/* The pass embeds the identity it proves, not only in the signature but in
 * cleartext: the race this answers is the reload-order mint. A cookieless
 * in-flight request (the mount's history read, for instance) mints a fresh
 * `aid` whose Set-Cookie can land AFTER the verify exchange's, clobbering
 * the identity the pass was signed over — and then nothing verifies the
 * pass, because it proofs the wrong id. Reading the identity out of the
 * verified pass lets the entry heal the `aid` back, so the proof and the
 * identity it proves can never drift apart. The binding is unchanged: the
 * signature covers exactly this identity, and a pass presented against any
 * other still fails. */
export async function issueTurnstilePass(
  identity: string, secret: string, nowMs: number,
): Promise<string> {
  const expiresAt = nowMs + TURNSTILE_WINDOW_MS;
  const signature = await hmacHex(secret, payload(identity, expiresAt));
  return cookie(`${String(expiresAt)}.${identity}.${signature}`);
}

function parsePass(value: string): Pass | null {
  const match = PASS_PATTERN.exec(value);
  if (match === null) return null;
  const expiresAt = Number(match[1]);
  const identity = match[2];
  const signature = match[3];
  if (!Number.isSafeInteger(expiresAt) || identity === undefined || signature === undefined) return null;
  return { expiresAt, identity, signature };
}

/** The pass `value` holds, when its signature verifies at `nowMs`. The
 * embedded identity is checked against the signature, never against any
 * identity the request claims — the proof carries its own subject. */
async function verifiedPass(value: string, secret: string, nowMs: number): Promise<Pass | null> {
  const pass = parsePass(value);
  if (pass === null || pass.expiresAt <= nowMs) return null;
  const expected = await hmacHex(secret, payload(pass.identity, pass.expiresAt));
  return signaturesMatch(pass.signature, expected) ? pass : null;
}

/** The identity a live pass in `request` proves, or null. The proof is
 * self-describing, so the caller may heal a minted `aid` that drifted from
 * it — the reload-order race — instead of rejecting the visitor forever. */
export async function provenIdentity(
  request: Request, secret: string, nowMs: number,
): Promise<string | null> {
  const pass = await firstVerifiedCookie(request, PASS_COOKIE, (value) => verifiedPass(value, secret, nowMs));
  return pass?.identity ?? null;
}
