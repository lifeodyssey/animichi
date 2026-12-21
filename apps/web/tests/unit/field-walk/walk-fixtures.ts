/**
 * Field-walk test fixtures: real adapters (the in-memory fakes, never module
 * mocks) plus a scriptable connectivity seam and a recording object-URL
 * seam. One `makeWalkDeps()` call hands a test the full boundary the
 * controller consumes, with the guest draft pre-seeded so hydration resolves.
 */

import type { CheckInOutboxEntry } from "@animichi/contract";
import type { MemoryGuestStore } from "../../../src/platform/guest-store/memory";
import { createMemoryGuestStore } from "../../../src/platform/guest-store/memory";
import type { MemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { createCaptureShareExportAdapter } from "../../../src/platform/share/capture";
import type { CaptureShareExportAdapter } from "../../../src/platform/share/capture";
import { createFakeGeoAdapter } from "../../../src/platform/geo";
import type { WalkRouteDeps } from "../../../src/components/field-walk/lib/walk-deps";
import { clusterOfShrines, clusterOfStation, clusterOfUjiBridge, UJI_BRIDGE, UJI_SHRINE, KEIHAN_UJI_STATION } from "../../../src/features/pilgrimage-stage/stories-fixtures";

export { UJI_BRIDGE, UJI_SHRINE, KEIHAN_UJI_STATION };

export const WALK_DRAFT_ID = "route-walk-test";
export const WALK_ROUTE_ID = "route-walk-test";

/** Scriptable connectivity: tests flip `setOnline` and fire the event. */
export class FakeConnectivity {
  private onlineNow = true;
  private readonly listeners = new Set<() => void>();

  online(): boolean {
    return this.onlineNow;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Observable subscription count — the disposal proof reads it directly. */
  listenerCount(): number {
    return this.listeners.size;
  }

  setOnline(online: boolean): void {
    this.onlineNow = online;
    for (const listener of [...this.listeners]) listener();
  }
}

/** Recording object-URL seam: revocations are observable for the leak test. */
export class FakeObjectUrls {
  readonly revoked: string[] = [];
  private sequence = 0;

  create(blob: Blob): string {
    this.sequence += 1;
    return `blob:fake-photo-${String(this.sequence)}-${String(blob.size)}`;
  }

  revoke(url: string): void {
    this.revoked.push(url);
  }
}

export interface WalkTestDeps {
  readonly deps: WalkRouteDeps;
  readonly connectivity: FakeConnectivity;
  readonly objectUrls: FakeObjectUrls;
  readonly guestStore: MemoryGuestStore;
  readonly workbench: MemoryWorkbenchGateway;
  readonly shareExport: CaptureShareExportAdapter;
}

/** Clusters exactly as the chat session persists them into the guest draft. */
export function walkClustersJson(): string {
  return JSON.stringify([clusterOfStation(), clusterOfUjiBridge(), clusterOfShrines()]);
}

export function seededDraft() {
  return {
    draftId: WALK_DRAFT_ID,
    createdAt: "2026-12-21T00:00:00.000Z",
    pointIds: [KEIHAN_UJI_STATION.id, UJI_BRIDGE.id, UJI_SHRINE.id],
    clustersJson: walkClustersJson(),
  };
}

export interface WalkDepsOptions {
  readonly geoGranted?: boolean;
  readonly outbox?: readonly { entryId: string; pointId: string; checkedInAt: string; photoKey: undefined; note: undefined }[];
  readonly failSyncEntry?: (deviceId: string, entry: CheckInOutboxEntry) => string | undefined;
  readonly draft?: boolean;
}

/** The full injected boundary: memory adapters are real implementations. */
export function makeWalkDeps(options: WalkDepsOptions = {}): WalkTestDeps {
  const connectivity = new FakeConnectivity();
  const objectUrls = new FakeObjectUrls();
  const guestStore = createMemoryGuestStore({
    draft: options.draft === false ? undefined : seededDraft(),
    outbox: options.outbox ?? [],
  });
  const workbench = createMemoryWorkbenchGateway({ failSyncEntry: options.failSyncEntry });
  const shareExport = createCaptureShareExportAdapter();
  const geo = createFakeGeoAdapter(options.geoGranted === false ? { status: "denied" } : { status: "granted", lat: 34.8844, lng: 135.7998 });
  const deps: WalkRouteDeps = {
    workbench, guestStore, shareExport, geo, connectivity, objectUrls,
    now: () => 1_782_000_000_000,
    mintEntryId: (() => { let n = 0; return () => { n += 1; return `entry-${String(n)}`; }; })(),
  };
  return { deps, connectivity, objectUrls, guestStore, workbench, shareExport };
}

/** Flush pending microtasks — the controller's hydration and sync are promise chains. */
export async function flushAsync(rounds = 30): Promise<void> {
  for (let round = 0; round < rounds; round += 1) await Promise.resolve();
}
