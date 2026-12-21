/**
 * `SavedRouteLibraryHost` — the `/routes` composition layer (FE-T3C):
 * owns the `useMyRoutes` read and the auth posture, and hands the pure
 * `SavedRouteLibraryView` one of its five states. Guests get the sign-in
 * prompt without the read's noise; a signed-in visitor sees the read's own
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

function stateOf(read: MyRoutesState, signedOut: boolean, showSignIn: () => void): LibraryState {
  if (signedOut) return { kind: "signedOut", onSignIn: showSignIn };
  if (read.isPending) return { kind: "loading" };
  if (read.failed) return { kind: "error", onRetry: read.retry };
  return { kind: "ready", rows: read.routes.map(rowFromWire) };
}

export function SavedRouteLibraryHost() {
  const signIn = useSignInDisclosure();
  const anonymous = useAuthStatus() === "anonymous";
  /* Guests never fire the read: without a Bearer token it is a guaranteed
   * 401, and the signed-out posture is all they can render anyway. */
  const state = stateOf(useMyRoutes(!anonymous), anonymous, signIn.show);
  const view = <SavedRouteLibraryView state={state} copy={useAccountCopy()} locale={useLocale()} />;
  return <>{view}<LoginModal open={signIn.open} onClose={signIn.hide} returnTarget="/routes" /></>;
}
