/// <reference types="@cloudflare/workers-types" />

import { z } from "zod";
import { DEFAULT_IDENTITY_POLICY, type IdentityClassPolicy } from "../identity/auth.ts";
import type { GuardNamespace, GuardStore } from "./guard-store.ts";
import { guardCall, guardShard, type GuardShard } from "./guard-call.ts";

/**
 * Per-identity short-window abuse limiter (issue #274 / S1.8).
 *
 * Scope boundary: this is the *burst* control. The per-identity daily message
 * quota (fairness, with its own UI banner) is issue #282 and attaches to the
 * same anonymous identity without touching this module.
 */
export interface RateLimitConfig {
  readonly limit: number;
  readonly windowSeconds: number;
}

export interface WindowState {
  readonly startedAtMs: number;
  readonly count: number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly next: WindowState;
  readonly retryAfterSeconds: number;
}

/** The longest window, in seconds, that a guard accepts. Its reclaim alarm, two windows out, stays inside the range
 * a `Date` can hold (±8.64e15 ms) for any time before year 10000, the last year `utcDayKey` can name. */
export const MAX_WINDOW_SECONDS = 4_000_000_000_000;

/** A window length as a guard reads one: a finite number of seconds, no longer than `MAX_WINDOW_SECONDS`. zod's
 * `z.number()` refuses NaN and ±Infinity, which a JSON overflow (`1e999`) or a structured clone can carry. */
export const WindowSeconds = z.number().max(MAX_WINDOW_SECONDS);

const DEFAULT_LIMIT = defaultLimit(DEFAULT_IDENTITY_POLICY.anonymous);
const DEFAULT_WINDOW_SECONDS = defaultWindowSeconds(DEFAULT_IDENTITY_POLICY.anonymous);
export const RATE_LIMIT_KEY = "window";

/** The one class policy default a limiter falls back to; fail closed (throw)
 * if the matrix drops the class's rate limit rather than silently use a
 * divergent literal (AUTH-1 #945). */
function defaultLimit(policy: IdentityClassPolicy): number {
  const rateLimit = policy.rateLimit;
  if (rateLimit === null) throw new Error("identity class policy has no rate limit");
  return rateLimit.limit;
}

function defaultWindowSeconds(policy: IdentityClassPolicy): number {
  const rateLimit = policy.rateLimit;
  if (rateLimit === null) throw new Error("identity class policy has no rate limit");
  return rateLimit.windowSeconds;
}

function positiveInt(raw: unknown, fallback: number): number {
  const parsed = typeof raw === "string" ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** A window from config: a positive whole number of seconds, no longer than `MAX_WINDOW_SECONDS`. The cap has no
 * such bound: it never reaches the retry hint or the alarm. */
function windowSecondsFrom(raw: unknown, fallback: number): number {
  const parsed = positiveInt(raw, fallback);
  return parsed <= MAX_WINDOW_SECONDS ? parsed : fallback;
}

/** Read the limiter's window from config; never from a literal in the logic.
 * The default comes from the IdentityPolicy's anonymous class. */
export function rateLimitConfigFrom(env: Record<string, unknown>): RateLimitConfig {
  return {
    limit: positiveInt(env.ANON_RATE_LIMIT, DEFAULT_LIMIT),
    windowSeconds: windowSecondsFrom(env.ANON_RATE_LIMIT_WINDOW_SECONDS, DEFAULT_WINDOW_SECONDS),
  };
}

/** Read the authenticated-path limiter's window from config, independent of
 * the anonymous burst limiter so each surface can be tuned separately
 * (issue #284 / Task 9). The default is the IdentityPolicy's authenticated
 * class (60/60), NOT the anonymous 20/60 — the two classes deliberately
 * differ (AUTH-1 #945). */
export function authRateLimitConfigFrom(env: Record<string, unknown>): RateLimitConfig {
  return {
    limit: positiveInt(env.AUTH_RATE_LIMIT, defaultLimit(DEFAULT_IDENTITY_POLICY.authenticated)),
    windowSeconds: windowSecondsFrom(env.AUTH_RATE_LIMIT_WINDOW_SECONDS, defaultWindowSeconds(DEFAULT_IDENTITY_POLICY.authenticated)),
  };
}

const AUTH_IDENTITY_PREFIX = "authed:";

/**
 * Namespace an authenticated caller's limiter key from its verified user id
 * alone (issue #284 / T9-AC5). This is a pure function of the identity the
 * Worker itself verified — it must never take headers, `base_url`, or any
 * other caller-supplied input, so a forged/varied `X-BYOK-*` header can never
 * change whose allowance is spent. The prefix also keeps this namespace
 * disjoint from anonymous identities (always `anon_`-prefixed, see auth.ts).
 */
export function authenticatedRateLimitKey(userId: string): string {
  return `${AUTH_IDENTITY_PREFIX}${userId}`;
}

const AUTH_READ_KEY_PREFIX = "authed-read:";

/** The coarse key for an authenticated user's LOW-COST reads, deliberately
 * disjoint from the high-cost write/chat key above (`wrangler.toml`: paging
 * through session history must never 429 an unrelated chat turn, and the
 * reverse flood isolation holds both ways — reads starve reads, never the
 * write window). Same purity rule: a pure function of the verified identity,
 * never of any caller-supplied input. */
export function authenticatedReadRateLimitKey(userId: string): string {
  return `${AUTH_READ_KEY_PREFIX}${userId}`;
}

/** An identity's window as its shard stores it: a start or a count that is not a finite number makes it no window.
 * Keys beyond the two are dropped, because a newer version may write extra fields during a rolling deploy. */
const StoredWindow = z.object({ startedAtMs: z.number(), count: z.number() });

/** Narrow an untyped stored value back to a window, discarding anything else. */
export function parseWindowState(value: unknown): WindowState | null {
  const parsed = StoredWindow.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function currentWindow(state: WindowState | null, nowMs: number, windowMs: number): WindowState {
  const expired = state === null || nowMs - state.startedAtMs >= windowMs;
  return expired ? { startedAtMs: nowMs, count: 0 } : state;
}

function retryAfter(window: WindowState, nowMs: number, windowMs: number): number {
  return Math.max(1, Math.ceil((window.startedAtMs + windowMs - nowMs) / 1000));
}

function nextWindow(window: WindowState, allowed: boolean): WindowState {
  return allowed ? { startedAtMs: window.startedAtMs, count: window.count + 1 } : window;
}

/**
 * Advance the fixed window by one request. Pure: the caller injects `nowMs`,
 * so window expiry is exercised with a mocked clock rather than a real sleep.
 * A rejected request does not extend the window (no punitive lockout).
 */
export function stepWindow(
  state: WindowState | null, nowMs: number, config: RateLimitConfig,
): RateLimitDecision {
  const windowMs = config.windowSeconds * 1000;
  const window = currentWindow(state, nowMs, windowMs);
  const allowed = window.count < config.limit;
  const next = nextWindow(window, allowed);
  return { allowed, next, retryAfterSeconds: retryAfter(window, nowMs, windowMs) };
}

/**
 * Read-modify-write one identity's window inside its own DO shard. A
 * rejected request leaves `next` identical to the state already on disk
 * (`stepWindow` never extends a full window), so skipping the write on
 * rejection is a pure write-amplification fix, not a behavior change
 * (issue #284 / Task 9, P2-3) — an abuser hammering a burnt-out window
 * would otherwise cost one storage write per request forever.
 */
export async function consumeRateLimit(
  store: GuardStore,
  nowMs: number,
  config: RateLimitConfig,
): Promise<RateLimitDecision> {
  const decision = stepWindow(parseWindowState(await store.get(RATE_LIMIT_KEY)), nowMs, config);
  if (decision.allowed) await store.put(RATE_LIMIT_KEY, decision.next);
  return decision;
}

/** The verdict a shard answers: a retry hint that is not a finite number makes it no verdict.
 * Keys beyond the two are dropped, because a newer version may write extra fields during a rolling deploy. */
const ShardVerdict = z.object({ allowed: z.boolean(), retryAfterSeconds: z.number() });
/** What a shard's answer carries, and all the gateway reads of it: the shard keeps its window to itself. */
export type ShardVerdict = z.infer<typeof ShardVerdict>;

function parseVerdict(value: unknown): ShardVerdict | null {
  const parsed = ShardVerdict.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Call the shard and parse its verdict, returning null on ANY failure mode —
 * a non-2xx status, a rejected fetch promise (DO overload, a dropped network
 * connection, a mid-deploy reset), a shard that does not answer inside
 * `guardCall`'s deadline (EG-21), or a 200 whose body isn't the JSON we
 * expect. All of them are real Durable Object outage shapes, and no shard at
 * all, a guard namespace that is not bound (recorded by `guardShard`), is
 * answered as one. A caller turns a `null` into the class's POLICY failure
 * mode: `#680` made high-cost/write classes fail CLOSED on this outage, while
 * the anonymous coarse burst (its outer walls are Turnstile + the daily budget
 * latch) still fails open.
 */
async function fetchVerdict(shard: GuardShard | null, config: RateLimitConfig): Promise<ShardVerdict | null> {
  try {
    const response = await guardCall(shard, rateLimitRequest(config));
    return response?.ok === true ? parseVerdict(await response.json()) : null;
  } catch {
    return null;
  }
}

function rateLimitRequest(config: RateLimitConfig): Request {
  return new Request("https://edge-guard/rate-limit", { method: "POST", body: JSON.stringify(config) });
}

/**
 * Ask the identity's guard shard whether this request may proceed. Sharding by
 * identity keeps each limiter check a single-key transaction on one object. A
 * namespace that is not bound has no shard to ask, so it is no verdict.
 */
export function checkRateLimit(
  guard: GuardNamespace | undefined,
  identity: string,
  config: RateLimitConfig,
): Promise<ShardVerdict | null> {
  return fetchVerdict(guardShard(guard, `rate:${identity}`), config);
}
/** The durable tier's verdict for one check. `outage` means the Durable
 * Object was unreachable or its binding is missing; the CALLER applies the
 * class's failure mode (fail-closed for high-cost/write per `#680` AC4). */
export type DurableVerdict =
  | { readonly kind: "allowed" }
  | { readonly kind: "limited"; readonly retryAfterSeconds: number }
  | { readonly kind: "outage" };

/** Run the exact per-identity durable check and surface the outage as a
 * distinct verdict so fail-closed classes can reject on it (AC4). This is
 * still one single-key transaction on the identity's own shard. */
export async function durableBurstCheck(
  guard: GuardNamespace | undefined,
  identity: string,
  config: RateLimitConfig,
): Promise<DurableVerdict> {
  const limit = await checkRateLimit(guard, identity, config);
  if (limit === null) return { kind: "outage" };
  return limit.allowed
    ? { kind: "allowed" }
    : { kind: "limited", retryAfterSeconds: limit.retryAfterSeconds };
}
