/**
 * The headless field-walk controller — the one owner of every async flow the
 * `/walk/$id` field mode runs: guest-draft hydration, the mountain offline
 * outbox (enqueue on the hanko tap, replay on reconnect), the one-shot geo
 * proximity fix, object URLs with disciplined revocation, EXIF-stripped
 * share. Pure TypeScript over the injected `WalkRouteDeps` seams — zero
 * React, zero DOM. State ownership: ONE immutable snapshot, ONE subscriber
 * channel; continuations never write stale truth — the sync loop is
 * serialized and every completion re-reads the outbox before applying it.
 */

import type { PointClusterView } from "../../../features/itinerary-session/contract";
import { enqueueOfflineCheckIn, replayCheckInOutbox } from "../../../features/itinerary-session/outbox";
import { readWalkStore } from "./walk-hydration";
import type { StoreRead } from "./walk-hydration";
import { deviceIdOf, entriesOfRoute, hydrationPatch, mintEntryId, outboxPatch, parseSeedClusters, withoutPoint } from "./walk-ledger";
export { sessionViewOf } from "./walk-ledger";
import { stripExif } from "../../../platform/share/exif-strip";
import type { OfflineCheckInEntry } from "../../../platform/ports";
import type { WalkRouteDeps } from "./walk-deps";
import type { WalkGeo, WalkSelection } from "./walk-state";

export interface WalkControllerSnapshot {
  readonly phase: "hydrating" | "ready";
  /** True only while the first store read is in flight — the loading state
   * never outlives hydration, so an empty draft settles into the empty
   * state instead of spinning forever (B6). */
  readonly hydrating: boolean;
  /** Honest degraded-storage signal: the draft/outbox could not even be read. */
  readonly hydrationFailed: boolean;
  readonly clusters: readonly PointClusterView[];
  readonly draftId: string | undefined;
  readonly selection: WalkSelection | undefined;
  readonly online: boolean;
  readonly pendingOutboxCount: number;
  readonly syncing: boolean;
  readonly syncedPointIds: ReadonlySet<string>;
  readonly queuedPointIds: ReadonlySet<string>;
  readonly geo: WalkGeo;
  readonly fieldPhotoUrls: Readonly<Record<string, string>>;
  readonly sharing: boolean;
  readonly revision: number;
}

export interface WalkController {
  snapshot(): WalkControllerSnapshot;
  subscribe(listener: () => void): () => void;
  selectStop(pointId: string): void;
  checkIn(pointId: string): void;
  share(pointId: string): void;
  pickPhoto(file: File): void;
  retrySync(): void;
  dispose(): void;
}

export interface WalkControllerOptions {
  readonly routeId: string;
  readonly deps: WalkRouteDeps;
}

/** Create and start one field-walk controller. */
export function createWalkController(options: WalkControllerOptions): WalkController {
  const controller = new WalkControllerImpl(options);
  controller.start();
  return controller;
}

interface PhotoLedger {
  readonly urls: Readonly<Record<string, string>>;
  readonly blobs: ReadonlyMap<string, Blob>;
}

const EMPTY_SNAPSHOT: WalkControllerSnapshot = {
  phase: "hydrating", hydrating: true, hydrationFailed: false, clusters: [], draftId: undefined, selection: undefined,
  online: true, pendingOutboxCount: 0, syncing: false,
  syncedPointIds: new Set(), queuedPointIds: new Set(),
  geo: undefined, fieldPhotoUrls: {}, sharing: false, revision: 0,
};

class WalkControllerImpl implements WalkController {
  private readonly options: WalkControllerOptions;
  private readonly listeners = new Set<() => void>();
  private state: WalkControllerSnapshot = EMPTY_SNAPSHOT;
  private photos: PhotoLedger = { urls: {}, blobs: new Map() };
  private disposed = false;
  private hydrated = false;
  private hydrationInFlight = false;
  private syncChain = Promise.resolve();
  private unsubscribeConnectivity: (() => void) | undefined;

  constructor(options: WalkControllerOptions) {
    this.options = options;
  }

  start(): void {
    this.state = { ...this.state, online: this.options.deps.connectivity.online() };
    this.unsubscribeConnectivity = this.options.deps.connectivity.subscribe(() => { this.onConnectivityChange(); });
    void this.hydrate();
    void this.fixGeo();
  }

  snapshot(): WalkControllerSnapshot {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  selectStop(pointId: string): void {
    if (this.disposed) return;
    this.commit({ selection: { pointId } });
  }

  checkIn(pointId: string): void {
    if (this.disposed || !this.hydrated) return;
    if (this.isStamped(pointId)) return;
    this.commit({ queuedPointIds: new Set([...this.state.queuedPointIds, pointId]) });
    void this.persistCheckIn(pointId);
  }

  share(pointId: string): void {
    if (this.disposed || this.state.sharing) return;
    this.commit({ sharing: true });
    void this.performShare(pointId).catch(() => undefined).finally(() => { this.commitQuiet({ sharing: false }); });
  }

  pickPhoto(file: File): void {
    if (this.disposed) return;
    const pointId = this.state.selection?.pointId;
    if (pointId === undefined) return;
    this.replacePhoto(pointId, file);
    this.commit({ fieldPhotoUrls: this.photos.urls });
  }

  retrySync(): void {
    if (this.disposed || this.hydrationInFlight) return;
    if (this.state.hydrationFailed) {
      void this.hydrate();
      return;
    }
    this.enqueueSync();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeConnectivity?.();
    for (const url of Object.values(this.photos.urls)) this.options.deps.objectUrls.revoke(url);
    this.photos = { urls: {}, blobs: new Map() };
    this.listeners.clear();
  }

  private isStamped(pointId: string): boolean {
    return this.state.syncedPointIds.has(pointId) || this.state.queuedPointIds.has(pointId);
  }

  private replacePhoto(pointId: string, file: File): void {
    const created = this.options.deps.objectUrls.create(file);
    const previous = this.photos.urls[pointId];
    if (previous !== undefined) this.options.deps.objectUrls.revoke(previous);
    const urls = { ...this.photos.urls, [pointId]: created };
    const blobs = new Map(this.photos.blobs);
    blobs.set(pointId, file);
    this.photos = { urls, blobs };
  }

  private onConnectivityChange(): void {
    if (this.disposed) return;
    const online = this.options.deps.connectivity.online();
    this.commit({ online });
    if (online) this.enqueueSync();
  }

  /* A store that cannot even open (private-mode IndexedDB blocks, quota
   * denials) hydrates as no-draft-no-outbox rather than wedging the walk:
   * the field surface still renders, and a check-in's own enqueue failure
   * rolls its stamp back honestly. */
  private async hydrate(): Promise<void> {
    this.hydrationInFlight = true;
    const read = await readWalkStore(this.options.routeId, this.options.deps);
    this.hydrationInFlight = false;
    if (this.disposed) return;
    this.hydrated = true;
    this.applyHydration(read, read.failed);
    if (this.state.online) this.enqueueSync();
  }

  private applyHydration(read: StoreRead, failed: boolean): void {
    const clusters = read.clustersJson === undefined ? [] : parseSeedClusters(read.clustersJson);
    const patch = hydrationPatch(this.state, clusters, read.draftId, read.outbox);
    this.commit({ ...patch, phase: "ready", hydrating: false, hydrationFailed: failed });
  }

  private async persistCheckIn(pointId: string): Promise<void> {
    const entry = this.mintEntry(pointId);
    const enqueued = await this.tryEnqueue(pointId, entry);
    if (!enqueued) return;
    await this.refreshOutbox();
    if (this.state.online) this.enqueueSync();
  }

  /* A refused enqueue rolls the optimistic stamp back honestly — the hanko
   * never claims a check-in the outbox does not hold. */
  private async tryEnqueue(pointId: string, entry: OfflineCheckInEntry): Promise<boolean> {
    try {
      await enqueueOfflineCheckIn(this.options.deps.guestStore, entry);
      return true;
    } catch {
      this.commitQuiet({ queuedPointIds: withoutPoint(this.state.queuedPointIds, pointId) });
      return false;
    }
  }

  private mintEntry(pointId: string): OfflineCheckInEntry {
    const now = this.options.deps.now ?? (() => Date.now());
    return { entryId: mintEntryId(this.options.deps), pointId, checkedInAt: new Date(now()).toISOString(), photoKey: undefined, note: undefined, routeId: this.options.routeId };
  }

  private enqueueSync(): void {
    this.syncChain = this.syncChain.then(() => this.performSync(), () => this.performSync());
  }

  private async performSync(): Promise<void> {
    if (this.disposed || !this.state.online || this.state.syncing) return;
    this.commitQuiet({ syncing: true });
    try {
      await replayCheckInOutbox(this.outboxPorts(), deviceIdOf(this.options.routeId), undefined, this.ownsEntry);
    } catch {
      /* offline or upstream failure: entries stay queued for the next replay */
    }
    this.commitQuiet({ syncing: false });
    await this.refreshOutbox();
  }

  private outboxPorts() {
    return { workbench: this.options.deps.workbench, guestStore: this.options.deps.guestStore };
  }

  /* Strict ownership: only entries minted under THIS walk replay under its
   * device key — another walk's stamps stay queued for its own replay, and
   * unscoped legacy entries upload nowhere rather than under a wrong key. */
  private readonly ownsEntry = (entry: OfflineCheckInEntry): boolean => entry.routeId === this.options.routeId;

  /* No pre-await guard here: the only correctness boundary is AFTER the
   * read resolves — a disposal landing mid-read must silence the commit,
   * and the pre-check would only shave one harmless read while inviting
   * narrowing analysis to lie about the post-await one. */
  private async refreshOutbox(): Promise<void> {
    const remaining = await this.options.deps.guestStore.readCheckInOutbox().catch(() => "failed" as const);
    if (this.disposed || remaining === "failed") return;
    this.commit(outboxPatch(this.state, entriesOfRoute(remaining, this.options.routeId)));
  }

  /* `isDisposed` reads through an accessor on purpose: every post-await
   * boundary in this class must evaluate the LIVE field, and direct field
   * reads invite flow analysis to narrow a mutable owner flag to `false`. */
  private isDisposed(): boolean {
    return this.disposed;
  }

  private async performShare(pointId: string): Promise<void> {
    const photo = await this.sharePhoto(pointId);
    if (this.isDisposed()) return;
    const title = this.pointName(pointId);
    const card = await this.options.deps.shareExport.exportCard({ draftId: this.state.draftId ?? "", title, sanitizedPhotoBlob: photo });
    if (this.isDisposed()) return;
    await this.options.deps.shareExport.shareCard(card, title);
  }

  private async sharePhoto(pointId: string): Promise<Blob | undefined> {
    const original = this.photos.blobs.get(pointId);
    if (original === undefined) return undefined;
    return stripExif(original);
  }

  private pointName(pointId: string): string {
    for (const cluster of this.state.clusters) {
      if (cluster.anchorPoint.id === pointId) return cluster.anchorPoint.name;
      const member = cluster.memberPoints.find((point) => point.id === pointId);
      if (member !== undefined) return member.name;
    }
    return "";
  }

  private async fixGeo(): Promise<void> {
    const permission = await this.options.deps.geo.requestPermission().catch(() => ({ status: "denied" as const }));
    if (this.disposed) return;
    const geo = permission.status === "granted" ? { status: "granted" as const, latitude: permission.lat, longitude: permission.lng } : { status: "denied" as const };
    this.commit({ geo });
  }

  private commitQuiet(patch: Partial<WalkControllerSnapshot>): void {
    if (this.disposed) return;
    this.commit(patch);
  }

  private commit(patch: Partial<WalkControllerSnapshot>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch, revision: this.state.revision + 1 };
    for (const listener of [...this.listeners]) listener();
  }
}
