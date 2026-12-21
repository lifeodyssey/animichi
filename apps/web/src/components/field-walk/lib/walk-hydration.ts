/**
 * The hydration boundary read of the walk controller — everything the walk
 * loads from storage and the saved-route seam BEFORE the first commit.
 * Precedence is the URL's truth: the owned saved route for
 * `/walk/<saved-id>` first (its route-keyed offline snapshot included);
 * the guest draft only when its identity matches the address — an unrelated
 * draft NEVER renders under another route's URL. Pure dataflow over the
 * injected deps: no controller state, no commits, no listeners.
 */

import type { OfflineCheckInEntry } from "../../../platform/ports";
import { entriesOfRoute, outboxWithClusters } from "./walk-ledger";
import type { WalkRouteDeps } from "./walk-deps";

/** One hydration read: the persisted truth or its honest failure. */
export interface StoreRead {
  readonly clustersJson: string | undefined;
  readonly draftId: string | undefined;
  readonly outbox: readonly OfflineCheckInEntry[];
  readonly failed: boolean;
}

type GuestDraft = Awaited<ReturnType<WalkRouteDeps["guestStore"]["readDraft"]>>;

interface DraftRead {
  readonly draft: GuestDraft;
  readonly outbox: readonly OfflineCheckInEntry[];
  readonly failed: boolean;
}

/** Read the walk's hydration inputs in URL precedence: saved route first,
 * then the identity-matched guest draft. A rejecting guest store (IndexedDB
 * unavailable in private browsing) never preempts the network-reachable
 * saved route — `failed` reports only when BOTH reads come back empty. */
export async function readWalkStore(routeId: string, deps: WalkRouteDeps): Promise<StoreRead> {
  const draftRead = await readDraftSafely(deps);
  const scoped = entriesOfRoute(draftRead.outbox, routeId);
  const loaded = await loadSavedRoute(routeId, deps);
  if (loaded !== undefined) return { clustersJson: JSON.stringify(loaded.clusters), draftId: routeId, outbox: scoped, failed: false };
  if (draftRead.failed) return { clustersJson: undefined, draftId: undefined, outbox: [], failed: true };
  if (!draftMatchesUrl(routeId, draftRead.draft)) return { clustersJson: undefined, draftId: undefined, outbox: [], failed: false };
  return { clustersJson: draftRead.draft?.clustersJson, draftId: draftRead.draft?.draftId, outbox: outboxWithClusters(draftRead.draft?.clustersJson, scoped), failed: false };
}

async function loadSavedRoute(routeId: string, deps: WalkRouteDeps) {
  const loadRoute = deps.loadRoute;
  if (loadRoute === undefined) return undefined;
  return loadRoute(routeId).catch(() => undefined);
}

/* Identity validation: the single browser-wide guest draft belongs to
 * `/walk/draft` or to the address carrying its own id — never to a saved
 * route's UUID, so `/walk/<other-id>` can never display a stranger's draft. */
function draftMatchesUrl(routeId: string, draft: GuestDraft): boolean {
  if (draft === undefined) return false;
  return routeId === "draft" || draft.draftId === routeId;
}

async function readDraftSafely(deps: WalkRouteDeps): Promise<DraftRead> {
  try {
    const draft = await deps.guestStore.readDraft();
    const outbox = await deps.guestStore.readCheckInOutbox();
    return { draft, outbox, failed: false };
  } catch {
    return { draft: undefined, outbox: [], failed: true };
  }
}
