/**
 * `HostDrawer` — the deferred-auth drawer's mount discipline, split out
 * of `AgentBridgeHost` so the wiring file stays inside its line budget:
 * the drawer loads strictly on demand, stays mounted once opened, and
 * claims the guest draft under the device identity before refreshing
 * the host's auth verdict.
 */

import { Suspense, lazy, useEffect, useState } from "react";
import type { AuthStatusView } from "../../platform/ports";
import type { AgentBridgeHostProps } from "./AgentBridgeHost";
import { deferredAuthLabelsFor } from "./workbench-copy";

/* The deferred-auth drawer loads strictly on demand — a guest who never
 * taps Save never pays for it. The agent bridge is NOT split out: it mounts
 * with the workbench on every visit anyway (a lazy boundary here only added
 * a post-mount waterfall for bytes the visitor always downloads), so it
 * ships inside the budgeted `chat-*.js` entry where its cost is measured. */
const LazyDeferredAuthDrawer = lazy(async () => {
  const module = await import("../../features/deferred-auth/DeferredAuthDrawer");
  return { default: module.DeferredAuthDrawer };
});

type PatchDrawer = (next: { drawerOpen: boolean }) => void;

/* The draft claim belongs to the DEVICE that built the guest draft, not the
 * conversation session: the edge keys the claim on the device identity. */
function claimAndRefresh(props: AgentBridgeHostProps, refreshAuth: () => void): () => Promise<void> {
  return async () => {
    await props.ports.workbench.claimGuestDraft(props.session.deviceId);
    refreshAuth();
  };
}

function drawerProps(props: AgentBridgeHostProps, authStatus: AuthStatusView, drawerOpen: boolean, patch: PatchDrawer, refreshAuth: () => void) {
  return {
    open: drawerOpen, routeTitle: props.copy.saveTitleDefault, authStatus, onSendMagicLink: props.magicLink,
    labels: deferredAuthLabelsFor(props.copy.locale),
    onOpenChange: (open: boolean) => { patch({ drawerOpen: open }); },
    onClaimGuestDraft: claimAndRefresh(props, refreshAuth),
  };
}

/* The drawer stays mounted once it has opened (its close animation and
 * internal field state belong to one continuous save flow), but it never
 * loads for a visitor who never taps Save. */
function useEverOpened(drawerOpen: boolean): boolean {
  const [everOpened, setEverOpened] = useState(drawerOpen);
  useEffect(() => { if (drawerOpen) setEverOpened(true); }, [drawerOpen]);
  return everOpened;
}

export function HostDrawer({ props, authStatus, drawerOpen, patch, refreshAuth }: Readonly<{ props: AgentBridgeHostProps; authStatus: AuthStatusView; drawerOpen: boolean; patch: PatchDrawer; refreshAuth: () => void }>) {
  const everOpened = useEverOpened(drawerOpen);
  if (!everOpened) return null;
  return (
    <Suspense fallback={null}>
      <LazyDeferredAuthDrawer {...drawerProps(props, authStatus, drawerOpen, patch, refreshAuth)} />
    </Suspense>
  );
}
