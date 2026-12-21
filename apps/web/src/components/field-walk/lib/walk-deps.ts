/**
 * The dependency bundle of the field-walk composition root: the runtime
 * ports the walk consumes plus the two seams jsdom and the workshop cannot
 * supply — browser connectivity events and object-URL minting. Injecting
 * them keeps every behavior testable with zero mocks: the memory adapters
 * are real implementations, not spies over internals.
 */

import type { GeoPlatform, GuestStorePort, ShareExportPort, WorkbenchGatewayPort } from "../../../platform/ports";
import type { WalkRouteLoader } from "./walk-route-loader";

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
  /** Loads the owned saved route for `/walk/<saved-id>` — absent or
   * answering `undefined` hands hydration to the validated guest draft. */
  readonly loadRoute?: WalkRouteLoader;
  readonly now?: () => number;
  /** One-shot entry ids: stable per check-in, unique per tap. */
  readonly mintEntryId?: () => string;
}

/** The production browser connectivity seam. The `online`/`offline` window
 * listeners attach inside `subscribe` — never at factory creation — and are
 * removed by the returned unsubscribe, so a mounted → unmounted walk leaves
 * exactly zero listeners behind (B2: StrictMode included). */
export function browserConnectivity(): ConnectivitySource {
  return {
    online: () => navigatorOnline(),
    subscribe: (listener) => attachConnectivity(listener),
  };
}

function attachConnectivity(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

/* Only an explicit `false` means offline: server renderers and older test
 * hosts either lack `navigator` entirely or expose one without `onLine`, and
 * both must read as online — never as a false offline claim. */
function navigatorOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  const onLine: unknown = navigator.onLine;
  return onLine === undefined ? true : onLine === true;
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
