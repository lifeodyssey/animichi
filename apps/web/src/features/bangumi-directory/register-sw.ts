/**
 * Registration of the network-first `/anime` service worker (spec X7 hard
 * AC): a navigation always tries the network and the cache only backs an
 * offline failure. Structural navigator type: jsdom and older browsers lack
 * `serviceWorker`, so the guard is a real runtime branch.
 */

import { useEffect } from "react";

export interface SwNavigator {
  readonly serviceWorker?: { register(url: string): Promise<unknown> };
}

/** Register `/sw.js` where the platform offers a service worker — except in
 * the offline dev mock, which owns the service-worker scope itself. */
export function registerDirectorySw(nav: SwNavigator, devMockActive: boolean): void {
  if (devMockActive || !nav.serviceWorker) return;
  nav.serviceWorker.register("/sw.js").catch(() => undefined);
}

/* A walker who reached `/walk/<id>` by client-side navigation never fetched
 * its document, so nothing cached the shell yet: the page asks the active
 * worker to fetch its own URL once online, and the worker stores it under
 * the shared generic shell key every walk falls back to. Silent on any
 * platform without a controller — the direct-navigation warm already
 * covered those visits. */
export function warmWalkShell(nav: { readonly serviceWorker?: { readonly controller?: { postMessage(message: unknown): void } | null } }, url: string): void {
  nav.serviceWorker?.controller?.postMessage({ type: "WARM_WALK_SHELL", url });
}

export function useRegisterDirectorySw(): void {
  useEffect(() => {
    registerDirectorySw(globalThis.navigator, __ANIMICHI_DEV_MOCK__);
  }, []);
}
