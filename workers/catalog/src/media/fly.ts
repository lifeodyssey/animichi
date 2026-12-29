import { ANITABI_USER_AGENT } from "@animichi/contract/anitabi-display";
import { REFUSAL_REASON, REFUSED, RELAYED, RESPONSE_MARKER, signedHeaders } from "../ingest/anitabi-egress";
import { deadline, type Target } from "./r2";
import { boundedBytes, cancelBody, receive, thumbnail } from "./thumbnail";
import type { Photo } from "./image-response";

type Answer = Pick<Response, "status" | "headers"> & { body: ReadableStream<Uint8Array> | null };
export type ImageFetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal; redirect?: "manual" },
) => Promise<Answer>;

const MAX_REFUSAL_BYTES = 1024;
type Pull = Photo | "gone" | "ceiling" | null;

/**
 * The factual outcome of one egress pull attempt — what the wire answered,
 * without any verdict folded in. `kind` is the terminal classification:
 *
 *   - `photo` — relayed 200 whose bytes passed verification (the pull result);
 *   - `gone` — relayed 404/410, the upstream's known-absent answer;
 *   - `ceiling` — the thumb pool's own exhaustion refusal, detail `unavailable`;
 *   - `egress-refused` — any OTHER refusal at the egress (auth, store outage,
 *     hourly ceilings, a malformed refusal body): never the upstream, never
 *     expected;
 *   - `denied` — relayed 403/429, the upstream refusing;
 *   - `unaccepted` — relayed bytes the raster/EOF verification rejected;
 *   - `other-relayed` — any other relayed status (redirects, 5xx);
 *   - `unmarked` — an answer without the egress marker: not the egress's own;
 *   - `network` — the attempt produced no answer at all: the fetch itself
 *     failed (DNS, TCP, TLS, timeout at connect), or the pull's own deadline
 *     aborted it before the bytes ever landed. Attempt observability counts
 *     it exactly once, with status 0 and no relay — an aborted attempt is an
 *     attempt, but it is never upstream traffic.
 *
 * `relayed` is the marker's own verdict: only the `relayed-upstream` arm carries
 * it, so a refusal refused before the relay never counts as upstream traffic.
 */
export interface OriginOutcome {
  readonly kind: "photo" | "gone" | "ceiling" | "egress-refused" | "denied" | "unaccepted" | "other-relayed" | "unmarked" | "network";
  readonly relayed: boolean;
  /** The HTTP status, or 0 when no answer ever arrived (network failure). */
  readonly status: number;
  /** The verified bytes, present only for `kind: "photo"`. */
  readonly photo: Photo | null;
}

/** Reports one finished pull attempt exactly once; never throws through. */
export type PullObserver = (outcome: OriginOutcome) => void;

export async function pull(
  fetchImpl: ImageFetchLike, key: string, target: Target & { url: string }, caller?: AbortSignal,
  observe?: PullObserver,
): Promise<Pull> {
  const signal = deadline(caller);
  const signature = await signedHeaders(key, new URL(target.url).pathname, Date.now());
  signal.throwIfAborted();
  const headers = { ...signature, "User-Agent": ANITABI_USER_AGENT };
  let outcome: OriginOutcome;
  try {
    const response = await receive(fetchImpl(target.url, { headers, redirect: "manual", signal }), signal);
    outcome = await classify(response, target, signal);
    // A completed classification is only the truth of a COMPLETED attempt.
    // An abort or timeout that landed mid-flight — before the headers, or
    // mid-body where the readers swallow their own interruption and hand
    // back a partial answer — must never surface as the answer it was
    // shaping up to be: a 503 ceiling body aborted halfway is not an
    // unexpected refusal, and a 429 cancelled during its stream teardown is
    // not upstream traffic. Throwing the signal HERE — after classification,
    // before the single report — routes every mid-flight interruption into
    // the catch's one network outcome, uniformly with every other interrupt.
    signal.throwIfAborted();
  } catch (error) {
    // Whatever interrupted the attempt — a transport failure, a refused
    // stream, OR the pull's own deadline — produced no usable answer, which
    // the network outcome names exactly once before the error travels on as
    // it always did. The deadline is not special-cased out of observability:
    // a timed-out attempt is still an attempt the dashboard must count.
    report({ kind: "network", relayed: false, status: 0, photo: null }, observe);
    throw error;
  }
  // Report BEFORE the abort check: a completed answer is the attempt's truth
  // even when the caller stopped listening, and the observer must see it.
  report(outcome, observe);
  signal.throwIfAborted();
  return pullOf(outcome);
}

/** Hand the outcome to the observer, whose own failure must never become the pull's. */
function report(outcome: OriginOutcome, observe: PullObserver | undefined): void {
  try {
    observe?.(outcome);
  } catch {
    // An observer is observability: its failure never changes the pull.
  }
}

/** The legacy pull result an outcome maps to — the unchanged caller contract. */
function pullOf(outcome: OriginOutcome): Pull {
  if (outcome.photo !== null) return outcome.photo;
  if (outcome.kind === "gone") return "gone";
  if (outcome.kind === "ceiling") return "ceiling";
  return null;
}

async function classify(res: Answer, target: Target, signal: AbortSignal): Promise<OriginOutcome> {
  const marker = res.headers.get(RESPONSE_MARKER);
  if (marker === REFUSED) return refusedOutcome(res, signal);
  if (marker !== RELAYED) {
    await cancelBody(res.body);
    return { kind: "unmarked", relayed: false, status: res.status, photo: null };
  }
  if (res.status === 200) return readRelay(res, target, signal);
  await cancelBody(res.body);
  if (res.status === 404 || res.status === 410) return { kind: "gone", relayed: true, status: res.status, photo: null };
  if (res.status === 403 || res.status === 429) return { kind: "denied", relayed: true, status: res.status, photo: null };
  return { kind: "other-relayed", relayed: true, status: res.status, photo: null };
}

/** The egress's own refusal: the thumb-pool exhaustion is the one expected kind. */
async function refusedOutcome(res: Answer, signal: AbortSignal): Promise<OriginOutcome> {
  const base = { relayed: false, status: res.status, photo: null };
  const reason = res.headers.get(REFUSAL_REASON);
  if (res.status !== 503 || reason !== "ceiling") {
    await cancelBody(res.body);
    return { kind: "egress-refused", ...base };
  }
  return { kind: await poolExhausted(res, signal) ? "ceiling" : "egress-refused", ...base };
}

/** Whether the refusal body carries the thumb pool's `unavailable` detail; every other shape is a plain refusal. */
async function poolExhausted(res: Answer, signal: AbortSignal): Promise<boolean> {
  if (!res.body) return false;
  const body = await boundedBytes(res.body, MAX_REFUSAL_BYTES, signal).catch(() => null);
  if (body === null) return false;
  let refusal: unknown;
  try {
    refusal = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return false;
  }
  return typeof refusal === "object" && refusal !== null && "detail" in refusal && refusal.detail === "unavailable";
}

async function readRelay(res: Answer, target: Target, signal: AbortSignal): Promise<OriginOutcome> {
  const type = res.headers.get("content-type");
  const raw = res.headers.get("content-length");
  const length = raw === null ? null : Number(raw);
  const photo = await thumbnail({ body: res.body, type, length }, target.plan, signal).catch((error: unknown) => {
    signal.throwIfAborted();
    void error;
    return null;
  });
  if (photo === null) {
    console.warn(JSON.stringify({
      event: "media_origin_photo_refused", point_id: target.pointId, status: res.status, content_type: type,
    }));
    return { kind: "unaccepted", relayed: true, status: res.status, photo: null };
  }
  return { kind: "photo", relayed: true, status: res.status, photo };
}
