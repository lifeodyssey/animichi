/// <reference types="@cloudflare/workers-types" />

import { withRequestId } from "../gateway/request-id.ts";
import type { GuardShard } from "./guard-call-pure.ts";
import type { GuardNamespace } from "./guard-store.ts";

export { guardCall, GUARD_CALL_TIMEOUT_MS, type GuardShard } from "./guard-call-pure.ts";

/**
 * One bounded call to a guard Durable Object (EG-21, issue #1343; 08-26 §3).
 *
 * The limiter's shard call had a `try`/`catch` and the budget latch's had
 * nothing, and neither had a deadline — so a hung shard held every fail-closed
 * `/v1/chat` open indefinitely instead of answering the 503 the policy designs
 * for it, while `/v1`'s own downstream hop had been bounded since #1220 (the
 * container fetch that motivated that bound was deleted in #1605).
 *
 * Every guard call also picks its shard here (`guardShard`), so a guard
 * namespace that is not bound, a configuration error, is recorded in one place
 * and reaches each caller as the no-answer it already handles.
 */

/** The one record of a missing guard binding: the binding's name and the
 * request's ID, never a value, a secret, an identity or a path. */
function logMissingGuardBinding(): void {
  console.error(JSON.stringify(withRequestId({ event: "edge_guard_binding_missing", binding: "EDGE_GUARD" })));
}

/**
 * The shard named `name` in the guard namespace, or null when the namespace is
 * not bound. The missing binding is recorded here, and the null then reaches
 * `guardCall` as no shard to ask: the same no-answer as a shard that fails, so
 * the durable limiter fails closed on it and the budget latch fails open, reading
 * "not latched" and skipping its write.
 */
export function guardShard(guard: GuardNamespace | undefined, name: string): GuardShard | null {
  if (guard === undefined) {
    logMissingGuardBinding();
    return null;
  }
  return guard.get(guard.idFromName(name));
}
