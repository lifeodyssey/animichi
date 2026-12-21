/**
 * `FieldWalkRouteView` — the `/walk/$id` runtime composition: a thin React
 * membrane over the headless walk controller. It owns exactly three things —
 * the controller's lifetime, the external-store subscription, and the
 * selection-binding photo-input ref — and nothing else: the mountain offline
 * outbox, geo fix, object URLs and EXIF-stripped share all live in
 * `lib/walk-controller.ts`, testable without a renderer.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { WalkLocale } from "./lib/walk-copy";
import { walkCopy } from "./lib/walk-copy";
import type { WalkController, WalkControllerSnapshot } from "./lib/walk-controller";
import { createWalkController, sessionViewOf } from "./lib/walk-controller";
import type { WalkRouteDeps } from "./lib/walk-deps";
import type { WalkSurfaceState } from "./lib/walk-state";
import type { WalkSurfaceHandlers } from "./FieldWalkSurface";
import { FieldWalkSurface } from "./FieldWalkSurface";

export interface FieldWalkRouteViewProps {
  readonly routeId: string;
  readonly deps: WalkRouteDeps;
  readonly locale?: WalkLocale;
}

function useWalkController(routeId: string, deps: WalkRouteDeps): WalkController {
  const [controller] = useState(() => createWalkController({ routeId, deps }));
  useEffect(() => () => { controller.dispose(); }, [controller]);
  return controller;
}

function useControllerSnapshot(controller: WalkController): WalkControllerSnapshot {
  const subscribe = useMemo(() => (listener: () => void) => controller.subscribe(listener), [controller]);
  return useSyncExternalStore(subscribe, () => controller.snapshot(), () => controller.snapshot());
}

function checkInsOf(snapshot: WalkControllerSnapshot): WalkSurfaceState["checkIns"] {
  return { syncedPointIds: snapshot.syncedPointIds, queuedPointIds: snapshot.queuedPointIds };
}

function connectivityOf(snapshot: WalkControllerSnapshot): WalkSurfaceState["connectivity"] {
  return { online: snapshot.online, pendingOutboxCount: snapshot.pendingOutboxCount, syncing: snapshot.syncing };
}

function surfaceStateOf(snapshot: WalkControllerSnapshot, locale: WalkLocale): WalkSurfaceState {
  const selection = snapshot.selection ?? { pointId: "" };
  const fixed = { selection, connectivity: connectivityOf(snapshot), checkIns: checkInsOf(snapshot) };
  const media = { geo: snapshot.geo, fieldPhotoUrls: snapshot.fieldPhotoUrls, sharing: snapshot.sharing };
  return { ...fixed, ...media, title: walkCopy("routeTitleFallback", locale) };
}

function handlersOf(controller: WalkController): WalkSurfaceHandlers {
  return {
    onSelectStop: (pointId) => { controller.selectStop(pointId); },
    onCheckIn: (pointId) => { controller.checkIn(pointId); },
    onShare: (pointId) => { controller.share(pointId); },
    onRetry: () => { controller.retrySync(); },
    onPhotoPicked: (file) => { controller.pickPhoto(file); },
  };
}

/** The composition root `/walk/$id` mounts: session-shaped view in, field
 * surface out — every async truth already resolved by the controller. */
export function FieldWalkRouteView({ routeId, deps, locale = "ja" }: FieldWalkRouteViewProps) {
  const controller = useWalkController(routeId, deps);
  const snapshot = useControllerSnapshot(controller);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const view = sessionViewOf(snapshot, routeId);
  return <FieldWalkSurface view={view} walk={surfaceStateOf(snapshot, locale)} locale={locale} handlers={handlersOf(controller)} photoInputRef={photoInputRef} />;
}
