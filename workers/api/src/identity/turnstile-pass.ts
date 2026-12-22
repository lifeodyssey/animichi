import { TURNSTILE_WINDOW_MS } from "@animichi/contract/constants";
import { firstVerifiedCookie } from "./cookie-header.ts";
import { hmacHex, SIGNATURE_PATTERN, signaturesMatch } from "./cookie-signature.ts";

const PASS_COOKIE = "turnstile_pass";
/** A whole pass value: its expiry in milliseconds, the identity it proves, a dot and its signature, with nothing after it. */
/** The only identity shape a pass may ever carry: the anonymous id's own
 * `anon_` prefix and its 32 lowercase hex digits — nothing else can sign
 * or verify, so a CRLF or a non-anonymous subject is rejected at parse
 * time rather than at some later comparison. */
const ANON_IDENTITY_PATTERN = /^anon_[0-9a-f]{32}$/;
/** A whole pass value: its expiry in milliseconds, the anonymous identity it proves, a dot and its signature, with nothing after it. */
const PASS_PATTERN = new RegExp(`^(\\d+)\\.(${ANON_IDENTITY_PATTERN.source.slice(1, -1)})\\.(${SIGNATURE_PATTERN.source})$`);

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
  /* Issuing is fail-closed too: a pass over anything but an anonymous id —
   * or over an identity string carrying a CR/LF — would write a Set-Cookie
   * header the value's own grammar smuggles through, so the shape is
   * enforced here rather than trusted to every caller. */
  if (!ANON_IDENTITY_PATTERN.test(identity)) throw new Error("turnstile pass identity must be an anonymous id");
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
