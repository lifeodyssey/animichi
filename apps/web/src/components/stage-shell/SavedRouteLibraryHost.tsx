/**
 * `SavedRouteLibraryHost` — the `/routes` composition layer (FE-T3C):
 * owns the `useMyRoutes` read and the auth posture, and hands the pure
 * `SavedRouteLibraryView` one of its five states. The unsettled `pending`
 * posture renders loading with zero network; guests get the sign-in prompt
 * without the read's noise; a signed-in visitor sees the read's own
 * loading/error/list lifecycle. Rows map from the wire through the feature's
 * pure `rowFromWire` — the wire carries no Bangumi membership or leg
 * durations yet, so the enrichment slots stay honestly empty.
 */

import { useState, useCallback } from "react";
import { SavedRouteLibraryView } from "../../features/account/SavedRouteLibraryView";
import type { LibraryState } from "../../features/account/SavedRouteLibraryView";
import { rowFromWire } from "../../features/account/lib/saved-route-rows";
import { useAccountCopy } from "../../features/account/copy";
import { useMyRoutes } from "../../features/my-routes/hooks";
import type { MyRoutesState } from "../../features/my-routes/hooks";
import { LoginModal } from "../../features/auth/ui/LoginModal";
import { useLocale } from "../../i18n/LocaleProvider";
import { useAuthStatus } from "../../lib/auth/session";

function useSignInDisclosure(): { readonly open: boolean; readonly show: () => void; readonly hide: () => void } {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => { setOpen(true); }, []);
  const hide = useCallback(() => { setOpen(false); }, []);
  return { open, show, hide };
}

function stateOf(read: MyRoutesState, status: "pending" | "authenticated" | "anonymous", showSignIn: () => void): LibraryState {
  /* `pending` renders the loading state before auth settles: anything else
   * would flash a posture the visitor may not be in. */
  if (status === "pending") return { kind: "loading" };
  if (status === "anonymous") return { kind: "signedOut", onSignIn: showSignIn };
  if (read.isPending) return { kind: "loading" };
  if (read.failed) return { kind: "error", onRetry: read.retry };
  return { kind: "ready", rows: read.routes.map(rowFromWire) };
}

export function SavedRouteLibraryHost() {
  const signIn = useSignInDisclosure();
  const status = useAuthStatus();
  /* The read fires only for a settled signed-in visitor: while auth is
   * pending there is no Bearer token yet (a fired request would be a
   * guaranteed 401), and for a guest it stays that way — the signed-out
   * posture is all they can render anyway. */
  const state = stateOf(useMyRoutes(status === "authenticated"), status, signIn.show);
  /* `/walk/$id` is live on main (FE-T3B): the FE-T3C default-off guard lifts,
   * so a filed SavedRoute offers its field-mode anchor. `encodeURIComponent`
   * is unnecessary noise here — the ids are wire-validated UUIDs. */
  const view = <SavedRouteLibraryView state={state} copy={useAccountCopy()} locale={useLocale()} walkEnabled />;
  return <>{view}<LoginModal open={signIn.open} onClose={signIn.hide} returnTarget="/routes" /></>;
}
