/**
 * The durable anonymous pass: the single-use Turnstile token is exchanged
 * at `POST /v1/turnstile/verify` exactly once, and the edge answers with
 * the HttpOnly `turnstile_pass` cookie — the ONLY artifact a later request
 * on a different Worker isolate can present, because siteverify accepts
 * the widget token exactly once, ever. Once the pass is established the
 * spent token is dropped: resending it would 403 any isolate that never
 * saw the first verification, while the pass cookie verifies everywhere.
 */

import { TURNSTILE_HEADER, TURNSTILE_VERIFY_PATH, TURNSTILE_WINDOW_MS } from "@animichi/contract/constants";
import { clearTurnstileToken } from "./token-store";
import { clearPassWarrant, passWarranted, recordPassWarrant } from "./pass-warrant";

/* The pass's establishment is client memory of a cookie the browser holds:
 * HttpOnly means nothing can read it back, so the exchange records the one
 * moment it was provably minted — AND the moment it provably dies: the
 * cookie expires with `TURNSTILE_WINDOW_MS` on the server, so a boolean
 * memory would ride a dead pass through every same-document re-entry after
 * five minutes, 403ing every send until the reload the SPA never takes. */
let passExpiresAt: number | null = null;
let inFlightExchange: Promise<boolean> | undefined;
/* The clock is a seam, not a constant: production rides `Date.now`, tests
 * drive the expiry boundary deterministically without a single real sleep. */
let passClock: () => number = () => Date.now();

/** How long the client trusts a pass its own exchange minted: exactly the
 * server's cookie window — a cookie minted NOW lives the whole window. */
export const PASS_CACHE_TTL_MS = TURNSTILE_WINDOW_MS;
/** A probe-established pass gets HALF the window: the cookie it confirmed
 * may have been minted minutes ago, and the probe cannot read how much of
 * its life remains — trusting it the full window would re-create the
 * dead-pass ride this module exists to kill. */
export const PROBE_PASS_CACHE_TTL_MS = PASS_CACHE_TTL_MS / 2;

/* Expiry-aware reading: a pass whose window closed is no pass at all, and
 * the memory clears itself so nothing downstream has to know the difference. */
function establishedPass(): boolean {
  if (passExpiresAt === null) return false;
  if (passClock() < passExpiresAt) return true;
  passExpiresAt = null;
  return false;
}

/** True while a verified pass is within its TTL — anonymous requests may
 * ride the pass cookie instead of a token header. */
export function turnstilePassEstablished(): boolean {
  return establishedPass();
}

/** Forget the pass — the widget error/expiry path and the server's explicit
 * Turnstile refusal, where the edge's answer can no longer be trusted to
 * carry the visitor either. Also resets the clock seam for test isolation. */
export function forgetTurnstilePass(): void {
  passExpiresAt = null;
  inFlightExchange = undefined;
  inFlightProbe = undefined;
  probeExhausted = false;
  passClock = () => Date.now();
  clearPassWarrant();
}

/** Test-only clock seam: drive the pass-expiry boundary without one real
 * wall-clock sleep. `forgetTurnstilePass` restores the production clock. */
export function overridePassClock(clock: () => number): void {
  passClock = clock;
}

/* A fresh pass is new information: the exhausted probe verdict — if any —
 * described a world without this pass, so probing must ask again after it
 * expires rather than dying on a stale refusal. */
function establishPass(ttlMs: number): void {
  passExpiresAt = passClock() + ttlMs;
  probeExhausted = false;
}

/* The verify answer has THREE endings, not two: `refused` (401/403) means
 * the server affirmatively holds no pass for this browser, while
 * `transient` (a 5xx or a network failure) means it never answered at
 * all. Collapsing them would let one offline blip wipe the warrant and
 * exhaust probing for the page's lifetime — a price only a refusal may
 * ever charge. */
type VerifyVerdict = "ok" | "refused" | "transient";

function verdictOf(status: number): VerifyVerdict {
  if (status >= 200 && status < 300) return "ok";
  return status === 401 || status === 403 ? "refused" : "transient";
}

/* The exchange itself: one POST, credentials included so the Set-Cookie
 * lands. A refused or unreachable verify leaves the token exactly where it
 * was — it is the visitor's only remaining credential, however fragile. */
async function postVerify(baseUrl: string, token: string): Promise<VerifyVerdict> {
  const init = { method: "POST", credentials: "include", headers: { [TURNSTILE_HEADER]: token } } as const;
  try {
    return verdictOf((await fetch(`${baseUrl}${TURNSTILE_VERIFY_PATH}`, init)).status);
  } catch {
    return "transient";
  }
}

/* Only a REFUSAL drops the warrant: it proves no pass exists, so the
 * warrant from an earlier life would only ever probe into refusals now.
 * A transient failure proves nothing — the live cookie may be perfectly
 * fine, and the next probe asks again. */
function settleExchange(verdict: VerifyVerdict): void {
  inFlightExchange = undefined;
  if (verdict === "refused") { clearPassWarrant(); return; }
  if (verdict === "transient") return;
  establishPass(PASS_CACHE_TTL_MS);
  clearTurnstileToken();
  recordPassWarrant();
}

async function completeExchange(verified: Promise<VerifyVerdict>): Promise<boolean> {
  const verdict = await verified;
  settleExchange(verdict);
  return verdict === "ok";
}

/** Exchange the freshly solved token for the durable pass cookie. Resolves
 * `true` only when the pass is established and the spent token dropped. The
 * exchange is idempotent: a second call while the first is in flight waits
 * on the same POST — the single-use token burns exactly once, ever. */
export function exchangeTurnstilePass(token: string, baseUrl = ""): Promise<boolean> {
  if (establishedPass()) return Promise.resolve(true);
  if (inFlightExchange !== undefined) return inFlightExchange;
  inFlightExchange = completeExchange(postVerify(baseUrl, token));
  return inFlightExchange;
}

/** Wait out any exchange already in flight — the header lane's sequencing
 * seam: a request fired while the exchange is still traveling must await
 * its ending, or it would burn the same single-use token the verify POST
 * is spending. Resolves `true` exactly when the pass is established. */
export async function awaitPassExchange(): Promise<boolean> {
  const pending = inFlightExchange;
  if (pending !== undefined) await pending;
  return establishedPass();
}

/* The probe: `verify` answers 204 to a tokenless request that holds a live
 * pass, so a bare POST IS the server's answer to "does the cookie carry
 * this browser" — the only truth a reload can still read, since module
 * memory dies with the page and the cookie is HttpOnly. Coalesced exactly
 * like the exchange: one POST in flight, ever. */
let inFlightProbe: Promise<boolean> | undefined;
/* A negative probe is the process's answer: the only later way a pass
 * appears is this tab's own exchange, which records itself — re-probing
 * every turn would tax every request for nothing. */
let probeExhausted = false;

/* A live probe establishes the memory; a refusal exhausts probing for
 * this page's lifetime and drops the warrant, since keeping it would
 * re-fire the same doomed POST on every reload. A transient failure
 * settles nothing: the warrant stays and the next probe asks again. */
function settleProbe(verdict: VerifyVerdict): void {
  inFlightProbe = undefined;
  if (verdict === "ok") { establishPass(PROBE_PASS_CACHE_TTL_MS); return; }
  if (verdict === "transient") return;
  probeExhausted = true;
  clearPassWarrant();
}

async function completeProbe(baseUrl: string): Promise<boolean> {
  const init = { method: "POST", credentials: "include" } as const;
  const verdict = await fetch(`${baseUrl}${TURNSTILE_VERIFY_PATH}`, init).then((response) => verdictOf(response.status), () => "transient" as const);
  settleProbe(verdict);
  return verdict === "ok";
}

/** Ask the server whether this browser already holds a live pass. A
 * positive answer establishes the memory for the rest of the process; a
 * refusal exhausts probing for this page's lifetime and clears the
 * sessionStorage warrant, so no later reload re-fires the doomed POST
 * either. A pass minted later is always this tab's own exchange, which
 * records itself — nothing is lost by never asking again. */
export function probeTurnstilePass(baseUrl = ""): Promise<boolean> {
  if (establishedPass()) return Promise.resolve(true);
  if (probeExhausted || !passWarranted()) return Promise.resolve(false);
  if (inFlightProbe !== undefined) return inFlightProbe;
  inFlightProbe = completeProbe(baseUrl);
  return inFlightProbe;
}
