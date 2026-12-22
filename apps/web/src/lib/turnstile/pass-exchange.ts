/**
 * The durable anonymous pass: the single-use Turnstile token is exchanged
 * at `POST /v1/turnstile/verify` exactly once, and the edge answers with
 * the HttpOnly `turnstile_pass` cookie — the ONLY artifact a later request
 * on a different Worker isolate can present, because siteverify accepts
 * the widget token exactly once, ever. Once the pass is established the
 * spent token is dropped: resending it would 403 any isolate that never
 * saw the first verification, while the pass cookie verifies everywhere.
 */

import { TURNSTILE_HEADER, TURNSTILE_VERIFY_PATH } from "@animichi/contract/constants";
import { clearTurnstileToken } from "./token-store";
import { clearPassWarrant, passWarranted, recordPassWarrant } from "./pass-warrant";

/* The pass's establishment is client memory of a cookie the browser holds:
 * HttpOnly means nothing can read it back, so the exchange records the one
 * moment it was provably minted. A reload loses the memory — the widget
 * re-arms and a fresh solve re-exchanges, which is exactly as expensive as
 * the pre-pass world and never worse. */
let passEstablished = false;
let inFlightExchange: Promise<boolean> | undefined;

/** True once a verify exchange succeeded in this session — anonymous
 * requests may ride the pass cookie instead of a token header. */
export function turnstilePassEstablished(): boolean {
  return passEstablished;
}

/** Forget the pass — the widget error/expiry path, where the edge's answer
 * can no longer be trusted to carry the visitor either. */
export function forgetTurnstilePass(): void {
  passEstablished = false;
  inFlightExchange = undefined;
  inFlightProbe = undefined;
  probeExhausted = false;
  clearPassWarrant();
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
  passEstablished = true;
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
  if (passEstablished) return Promise.resolve(true);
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
  return passEstablished;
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
  if (verdict === "ok") { passEstablished = true; return; }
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
  if (passEstablished) return Promise.resolve(true);
  if (probeExhausted || !passWarranted()) return Promise.resolve(false);
  if (inFlightProbe !== undefined) return inFlightProbe;
  inFlightProbe = completeProbe(baseUrl);
  return inFlightProbe;
}
