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
import { useQueries } from "@tanstack/react-query";
import { SavedRouteLibraryView } from "../../features/account/SavedRouteLibraryView";
import type { LibraryState } from "../../features/account/SavedRouteLibraryView";
import { coverFromItinerary, rowFromWire } from "../../features/account/lib/saved-route-rows";
import type { SavedRouteRow } from "../../features/account/lib/saved-route-rows";
import { planTimetableOptions } from "../../api/hooks/use-bangumi-directory";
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

function stateOf(read: MyRoutesState, status: "pending" | "authenticated" | "anonymous", showSignIn: () => void, covers: ReadonlyMap<string, string>): LibraryState {
  /* `pending` renders the loading state before auth settles: anything else
   * would flash a posture the visitor may not be in. */
  if (status === "pending") return { kind: "loading" };
  if (status === "anonymous") return { kind: "signedOut", onSignIn: showSignIn };
  if (read.isPending) return { kind: "loading" };
  if (read.failed) return { kind: "error", onRetry: read.retry };
  return { kind: "ready", rows: read.routes.map((route) => withCover(rowFromWire(route), covers.get(route.id))) };
}

function withCover(row: SavedRouteRow, cover: string | undefined): SavedRouteRow {
  return cover === undefined ? row : { ...row, coverUrl: cover };
}

/* The journal covers: one planned-itinerary read per route, reused from the
 * detail page's own cache key so a visitor who opened the timetable first
 * pays nothing here. A failed cover read degrades to the torii tile — the
 * list itself never blocks on a photo. */
function collectCovers(routes: MyRoutesState["routes"], queries: readonly { readonly data?: Parameters<typeof coverFromItinerary>[0] }[]): ReadonlyMap<string, string> {
  const covers = new Map<string, string>();
  routes.forEach((route, index) => {
    const cover = coverFromItinerary(queries[index]?.data);
    if (cover !== undefined) covers.set(route.id, cover);
  });
  return covers;
}

function useRouteCovers(read: MyRoutesState, enabled: boolean): ReadonlyMap<string, string> {
  const routes = enabled && !read.isPending && !read.failed ? read.routes : [];
  const queries = useQueries({
    queries: routes.map((route) => ({ ...planTimetableOptions(route.point_ids), retry: false, staleTime: 300_000 })),
  });
  return collectCovers(routes, queries);
}

export function SavedRouteLibraryHost() {
  const signIn = useSignInDisclosure();
  const status = useAuthStatus();
  /* The read fires only for a settled signed-in visitor: while auth is
   * pending there is no Bearer token yet (a fired request would be a
   * guaranteed 401), and for a guest it stays that way — the signed-out
   * posture is all they can render anyway. */
  const read = useMyRoutes(status === "authenticated");
  const covers = useRouteCovers(read, status === "authenticated");
  const state = stateOf(read, status, signIn.show, covers);
  const view = <SavedRouteLibraryView state={state} copy={useAccountCopy()} locale={useLocale()} />;
  return <>{view}<LoginModal open={signIn.open} onClose={signIn.hide} returnTarget="/routes" /></>;
}
