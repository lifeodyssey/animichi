/**
 * `FieldWalkRouteView` — the `/walk/$id` runtime composition: a thin React
 * membrane over the headless walk controller. It owns exactly three things —
 * the controller's lifetime, the external-store subscription, and the
 * selection-binding photo-input ref — and nothing else: the mountain offline
 * outbox, geo fix, object URLs and EXIF-stripped share all live in
 * `lib/walk-controller.ts`, testable without a renderer.
 *
 * B1/B4 discipline: the controller is created, started and disposed STRICTLY
 * inside `useEffect` — render carries zero side effects, SSR never starts
 * one, and navigating `/walk/A` → `/walk/B` remounts the keyed runtime so
 * controller A is disposed (listeners dropped, object URLs revoked) before
 * controller B hydrates fresh.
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

function useWalkController(routeId: string, deps: WalkRouteDeps): WalkController | undefined {
  const [instance, setInstance] = useState<WalkController | undefined>(undefined);
  useEffect(() => {
    const created = createWalkController({ routeId, deps });
    setInstance(created);
    return () => { created.dispose(); };
  }, [routeId, deps]);
  return instance;
}

function useControllerSnapshot(instance: WalkController): WalkControllerSnapshot {
  const subscribe = useMemo(() => (listener: () => void) => instance.subscribe(listener), [instance]);
  return useSyncExternalStore(subscribe, () => instance.snapshot(), () => instance.snapshot());
}

function checkInsOf(snapshot: WalkControllerSnapshot): WalkSurfaceState["checkIns"] {
  return { syncedPointIds: snapshot.syncedPointIds, queuedPointIds: snapshot.queuedPointIds };
}

function connectivityOf(snapshot: WalkControllerSnapshot): WalkSurfaceState["connectivity"] {
  return { online: snapshot.online, pendingOutboxCount: snapshot.pendingOutboxCount, syncing: snapshot.syncing };
}

function surfaceStateOf(snapshot: WalkControllerSnapshot, locale: WalkLocale, devPhotos: Readonly<Record<string, string>> | undefined): WalkSurfaceState {
  const selection = snapshot.selection ?? { pointId: "" };
  const fixed = { selection, connectivity: connectivityOf(snapshot), checkIns: checkInsOf(snapshot), hydrating: snapshot.hydrating };
  const media = { geo: snapshot.geo, fieldPhotoUrls: { ...devPhotos, ...snapshot.fieldPhotoUrls }, sharing: snapshot.sharing };
  return { ...fixed, ...media, title: walkCopy("routeTitleFallback", locale) };
}

/* Dev-mock only: the showcase's Uji bridge stop carries a reality photo so
 * the walk compare renders the authentic bridge ↔ bridge-reality split.
 * Folded out of production builds by the compile-time flag, and the user's
 * own captured photos always win over the seed. */
function useDevFieldPhotoUrls(): Readonly<Record<string, string>> | undefined {
  const [urls, setUrls] = useState<Readonly<Record<string, string>> | undefined>(undefined);
  useEffect(() => {
    if (!__ANIMICHI_DEV_MOCK__) return undefined;
    let live = true;
    void import("../../mocks/data").then((mocks) => { if (live) setUrls(mocks.MOCK_FIELD_PHOTO_URLS); });
    return () => { live = false; };
  }, []);
  return urls;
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

function FieldWalkRuntime({ routeId, deps, locale }: FieldWalkRouteViewProps) {
  const controller = useWalkController(routeId, deps);
  if (controller === undefined) return null;
  return <ControllerBoundWalk routeId={routeId} locale={locale ?? "ja"} controller={controller} />;
}

function ControllerBoundWalk({ routeId, locale, controller: instance }: Readonly<{ routeId: string; locale: WalkLocale; controller: WalkController }>) {
  const snapshot = useControllerSnapshot(instance);
  const devPhotos = useDevFieldPhotoUrls();
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const view = sessionViewOf(snapshot, routeId);
  const backHref = `/routes/${encodeURIComponent(routeId)}`;
  return <FieldWalkSurface view={view} walk={surfaceStateOf(snapshot, locale, devPhotos)} locale={locale} handlers={handlersOf(instance)} photoInputRef={photoInputRef} backHref={backHref} />;
}

/** The composition root `/walk/$id` mounts. `key={routeId}` is load-bearing:
 * it is the single mechanism that guarantees route switching disposes the
 * previous controller wholesale instead of reusing its stale session. */
export function FieldWalkRouteView(props: FieldWalkRouteViewProps) {
  return <FieldWalkRuntime key={props.routeId} {...props} />;
}
