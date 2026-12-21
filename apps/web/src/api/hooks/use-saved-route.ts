import { QueryClient, QueryClientContext, useMutation } from "@tanstack/react-query";
import type { UseMutationResult } from "@tanstack/react-query";
import { useCallback, useContext, useRef, useState } from "react";
import { IDEMPOTENCY_KEY_HEADER, type SaveSavedRouteInput, type SavedRoute } from "@animichi/contract";
import { users } from "../orpc";
import { isUnauthorized, statusOf } from "../unauthorized";

/* Re-exported so UI error surfaces can branch on a refusal without reaching
 * past `api/hooks` into the transport-side helpers. */
export { isUnauthorized };

/** The one transport call behind both the in-chat save and CompleteDeferredSave. */
export type SaveSavedRouteRequest = (input: SaveSavedRouteInput) => Promise<SavedRoute>;

/** FNV-1a 64-bit hash (BigInt): deterministic, dependency-free, and bounded,
 * so the same create payload yields the same Idempotency-Key across a reload
 * and across tabs (AC6). Not a security primitive. A 64-bit seed/primes carry a
 * ~2^-64 per-pair collision: two distinct payloads could hash to the same key
 * and fail server-side as a spurious 409. That is a safe-fail (the user saves
 * again under a fresh intent rather than ever overwriting/merging the wrong
 * route), so the tiny collision risk is accepted. The server additionally
 * compares a full canonicalFingerprint under the same key, so a same-key/diff-
 * payload 409 is the only collision surface. */
function fnv1a64(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < input.length; i++) {
    hash = (hash ^ BigInt(input.charCodeAt(i))) & 0xffffffffffffffffn;
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

/** The retry-safe key for a create: a stable hash of the canonical payload, so
 * double clicks, a reload, and a second tab re-sending the same route all reuse
 * one server-side idempotency row (issue #1011 AC6). */
export function idempotencyKeyFor(input: SaveSavedRouteInput): string {
  const canonical = JSON.stringify({
    v: 1, title: input.title, status: input.status, point_ids: input.point_ids,
  });
  return fnv1a64(canonical);
}

/**
 * users.saveSavedRoute through the memoized oRPC client, so the UI never
 * touches the transport (component -> hook -> client, per apps/web/AGENTS.md).
 * CompleteDeferredSave calls this outside React, which is why it is a plain
 * function rather than a TanStack mutation: the auth-callback replay has no
 * provider. Every create carries the payload-derived Idempotency-Key header so
 * reload and multi-tab retries dedupe server-side (issue #1011 AC6).
 */
export const saveSavedRouteRequest: SaveSavedRouteRequest = (input) =>
  users().saveSavedRoute.call(input, {
    context: { headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKeyFor(input) } },
  });

/**
 * unauthorized sends the caller back through the login wall; permanent is a
 * 4xx that retrying cannot fix — offering retry there would be a dead loop;
 * retryable covers 5xx, transport failures and the transient 4xx codes.
 */
export type SaveSavedRouteFailure = "unauthorized" | "permanent" | "retryable";
export type SaveSavedRouteStatus = "idle" | "saving" | "saved" | SaveSavedRouteFailure;

const TRANSIENT: ReadonlySet<number> = new Set([408, 425, 429]);

export function classifySaveFailure(error: unknown): SaveSavedRouteFailure {
  if (isUnauthorized(error)) return "unauthorized";
  const status = statusOf(error);
  if (status === undefined || status >= 500 || TRANSIENT.has(status)) return "retryable";
  return status >= 400 ? "permanent" : "retryable";
}

export interface SaveSavedRouteMutation {
  readonly status: SaveSavedRouteStatus;
  readonly save: (input: SaveSavedRouteInput) => Promise<SaveSavedRouteStatus>;
}

type Mutation = UseMutationResult<SavedRoute, Error, SaveSavedRouteInput>;

/** The card's status is a pure projection of the mutation, so useMutation is
 * the one state machine — no parallel useState lifecycle to drift apart. */
function mutationStatus(mutation: Mutation): SaveSavedRouteStatus {
  if (mutation.isPending) return "saving";
  if (mutation.isSuccess) return "saved";
  if (mutation.isError) return classifySaveFailure(mutation.error);
  return "idle";
}

/** The provider's client when one is mounted; otherwise a per-hook fallback,
 * because a bare card render has no QueryClientProvider and useMutation
 * requires a client either way. Invalidating the fallback is a harmless no-op
 * (nothing else uses it); when a provider IS present the resolved client is
 * the app's own, so the saved-routes list refresh reaches it. */
function useSaveClient(): QueryClient {
  const provided = useContext(QueryClientContext);
  const [fallback] = useState(() => new QueryClient());
  return provided ?? fallback;
}

function invalidateSavedRoutes(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: users().listSavedRoutes.key() });
}

function saveMutationOptions(request: SaveSavedRouteRequest, client: QueryClient) {
  return {
    mutationFn: (input: SaveSavedRouteInput) => request(input),
    onSuccess: () => { invalidateSavedRoutes(client); },
    // An offline tap still calls the transport and settles retryable at once,
    // instead of TanStack pausing the mutation until the browser reconnects.
    networkMode: "always" as const,
  };
}

/** A tap while a save is in flight is dropped rather than queued. This ref is
 * a re-entrancy guard, not a state machine: it only collapses a same-tick
 * double click, where the render-derived mutation state has not caught up yet.
 * Every status transition is owned by useMutation. */
interface Busy { current: boolean }

async function guardedSave(busy: Busy, run: () => Promise<SavedRoute>): Promise<SaveSavedRouteStatus> {
  if (busy.current) return "saving";
  busy.current = true;
  return run().then<SaveSavedRouteStatus, SaveSavedRouteStatus>(
    () => "saved",
    (error: unknown) => classifySaveFailure(error),
  ).finally(() => { busy.current = false; });
}

/** Save state for one card: a failure is retryable in place, never fatal. The
 * lifecycle is TanStack Query's useMutation — pending/success/error transitions,
 * unmount safety, and no stale response overwriting newer state are the
 * observer's own guarantees — with the busy ref dropping a double click before
 * a second mutation could ever start. Mutations do not auto-retry, so a retry
 * is always the user's own tap and reuses the payload-derived Idempotency-Key
 * inside saveSavedRouteRequest. */
function useGuardedSave(mutateAsync: Mutation["mutateAsync"]): SaveSavedRouteMutation["save"] {
  const busy = useRef(false);
  return useCallback(
    (input: SaveSavedRouteInput) => guardedSave(busy, () => mutateAsync(input)),
    [mutateAsync],
  );
}

export function useSavedRoute(request: SaveSavedRouteRequest = saveSavedRouteRequest): SaveSavedRouteMutation {
  const client = useSaveClient();
  const mutation = useMutation(saveMutationOptions(request, client), client);
  return { status: mutationStatus(mutation), save: useGuardedSave(mutation.mutateAsync) };
}
