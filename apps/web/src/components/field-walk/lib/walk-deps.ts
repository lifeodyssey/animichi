/**
 * The dependency bundle of the field-walk composition root: the runtime
 * ports the walk consumes plus the two seams jsdom and the workshop cannot
 * supply — browser connectivity events and object-URL minting. Injecting
 * them keeps every behavior testable with zero mocks: the memory adapters
 * are real implementations, not spies over internals.
 */

import type { GeoPlatform, GuestStorePort, ShareExportPort, WorkbenchGatewayPort } from "../../../platform/ports";

/** Browser connectivity as the walk bar consumes it. */
export interface ConnectivitySource {
  /** The current online fact. */
  online(): boolean;
  /** Subscribe to online/offline events; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

/** Mints and revokes object URLs for field photos the walker loads locally. */
export interface ObjectUrlFactory {
  create(blob: Blob): string;
  revoke(url: string): void;
}

/** The full dependency bundle of one `/walk/$id` mount. */
export interface WalkRouteDeps {
  readonly workbench: WorkbenchGatewayPort;
  readonly guestStore: GuestStorePort;
  readonly shareExport: ShareExportPort;
  readonly geo: GeoPlatform;
  readonly connectivity: ConnectivitySource;
  readonly objectUrls: ObjectUrlFactory;
  readonly now?: () => number;
  /** One-shot entry ids: stable per check-in, unique per tap. */
  readonly mintEntryId?: () => string;
}

/** The production browser connectivity seam. */
export function browserConnectivity(): ConnectivitySource {
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("online", notify);
    window.addEventListener("offline", notify);
  }
  return {
    online: () => navigatorOnline(),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/* Only an explicit `false` means offline: server renderers and older test
 * hosts either lack `navigator` entirely or expose one without `onLine`, and
 * both must read as online — never as a false offline claim. */
function navigatorOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

/** The production object-URL seam over `URL.createObjectURL`. */
export function browserObjectUrls(): ObjectUrlFactory {
  return {
    create: (blob) => URL.createObjectURL(blob),
    revoke: (url) => {
      URL.revokeObjectURL(url);
    },
  };
}
