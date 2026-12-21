/**
 * `SavedRouteSignInRequired` — the v4 sign-in wall of `/routes/$routeId`.
 * A route is its owner's, so a signed-out visitor never reaches an error
 * page: they are asked to sign in, in place, and the magic-link dialog opens
 * the shared auth flow (`features/auth/ui`, the one exempt shared boundary).
 * Three standing rules:
 *
 * 1. The wall evicts the session-scoped reads on mount — the cached saved
 *    routes list and any planned itineraries were fetched under the session
 *    that just ended, and a new account must never inherit them.
 * 2. In dev-mock mode the magic link cannot change the mock auth state, so
 *    the CTA is a direct mock sign-in jump instead of a dead-end dialog.
 * 3. Wall copy and dialog copy share one language: the provider the wall
 *    pins, never a hardcoded default.
 */

import { QueryClientContext } from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import { routePlanning, users } from "../../api/orpc";
import { Button, Surface } from "../../components/ui/index";
import { LocaleProvider, useLocale } from "../../i18n/LocaleProvider";
import type { Locale } from "../../i18n/locales";
import { mockSignedInUrl } from "../../lib/auth/dev-mock-auth-url";
import { MOCK_MODE_ENABLED } from "../../lib/auth/mock-mode-flag";
import { LoginModal } from "../auth/ui/LoginModal";
import { directoryCopyFor } from "./copy";

export type SavedRouteSignInRequiredProps = Readonly<{
  routeId: string;
  /** The `?hl=` the route was opened with, if any — it must survive the round trip. */
  hl: Locale | undefined;
  /** Dev-mock mode, injected rather than read off the compile-time constant so
   * both halves of the sign-in rule are executable test data. */
  devMockActive?: boolean;
}>;

/** A visitor the gateway no longer knows reads nothing twice: the cached list
 * and plans were fetched under the session that is gone. */
function useForgetSignedInReads(): void {
  const client = useContext(QueryClientContext);
  useEffect(() => {
    client?.removeQueries({ queryKey: users().listSavedRoutes.key() });
    client?.removeQueries({ queryKey: routePlanning().planItinerary.key() });
  }, [client]);
}

/** Where the magic link lands after login: this very route, in the language
 * the visitor read it in when they knocked. */
export function savedRouteReturnTarget(routeId: string, hl: Locale | undefined): string {
  const route = `/routes/${encodeURIComponent(routeId)}`;
  return hl === undefined ? route : `${route}?hl=${hl}`;
}

function SignInPanel({ copy, onSignIn }: Readonly<{ copy: ReturnType<typeof directoryCopyFor>; onSignIn: () => void }>) {
  return (
    <Surface variant="paper" className="mx-auto flex w-full max-w-md flex-col items-center gap-3 text-center">
      <h1 className="text-prose font-bold text-ink">{copy.signInTitle}</h1>
      <p className="text-body text-ink-secondary">{copy.signInBody}</p>
      <Button variant="primary" onClick={onSignIn}>{copy.signInCta}</Button>
    </Surface>
  );
}

function MockSignInPanel({ copy, routeId, hl }: Readonly<{ copy: ReturnType<typeof directoryCopyFor> } & Pick<SavedRouteSignInRequiredProps, "routeId" | "hl">>) {
  return (
    <Surface variant="paper" className="mx-auto flex w-full max-w-md flex-col items-center gap-3 text-center">
      <h1 className="text-prose font-bold text-ink">{copy.signInTitle}</h1>
      <p className="text-body text-ink-secondary">{copy.signInBody}</p>
      <a className="ui-tap v4-focus-ring inline-flex items-center justify-center gap-2 rounded-full border border-hairline bg-inari px-5 py-2 text-body font-medium text-on-inari no-underline transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none hover:bg-inari-pressed active:bg-inari-pressed" href={mockSignedInUrl(savedRouteReturnTarget(routeId, hl))} data-dev-mock-signin="true">{copy.signInCta}</a>
    </Surface>
  );
}

function ModalSignInSurface({ copy, routeId, hl }: Readonly<{ copy: ReturnType<typeof directoryCopyFor> } & Pick<SavedRouteSignInRequiredProps, "routeId" | "hl">>) {
  const [open, setOpen] = useState(false);
  return (
    <main className="flex w-full flex-col items-center px-4 py-16">
      <SignInPanel copy={copy} onSignIn={() => { setOpen(true); }} />
      <LoginModal open={open} onClose={() => { setOpen(false); }} returnTarget={savedRouteReturnTarget(routeId, hl)} />
    </main>
  );
}

function MockSignInSurface({ copy, routeId, hl }: Readonly<{ copy: ReturnType<typeof directoryCopyFor> } & Pick<SavedRouteSignInRequiredProps, "routeId" | "hl">>) {
  return (
    <main className="flex w-full flex-col items-center px-4 py-16">
      <MockSignInPanel copy={copy} routeId={routeId} hl={hl} />
    </main>
  );
}

function SignInSurface({ routeId, hl, devMockActive = MOCK_MODE_ENABLED }: SavedRouteSignInRequiredProps) {
  const copy = directoryCopyFor(useLocale());
  useForgetSignedInReads();
  if (devMockActive) return <MockSignInSurface copy={copy} routeId={routeId} hl={hl} />;
  return <ModalSignInSurface copy={copy} routeId={routeId} hl={hl} />;
}

/** The shared magic-link dialog reads its copy through `LocaleProvider`, so
 * the wall pins the provider even though its own copy is parameterized; the
 * panel reads `useLocale()` inside that provider, keeping wall and dialog in
 * one language even when no `?hl=` pins the page. */
export function SavedRouteSignInRequired(props: SavedRouteSignInRequiredProps) {
  return (
    <LocaleProvider pinned={props.hl}>
      <SignInSurface {...props} />
    </LocaleProvider>
  );
}
