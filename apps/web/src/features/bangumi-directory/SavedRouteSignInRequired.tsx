/**
 * `SavedRouteSignInRequired` — the v4 sign-in wall of `/routes/$routeId`.
 * A route is its owner's, so a signed-out visitor never reaches an error
 * page: they are asked to sign in, in place, and the magic-link dialog opens
 * the shared auth flow (`features/auth/ui`, the one exempt shared boundary).
 * The return target round-trips this route and its `?hl=` language exactly,
 * so the link lands the visitor back where they knocked.
 */

import { useState } from "react";
import { Button, Surface } from "../../components/ui/index";
import { LocaleProvider } from "../../i18n/LocaleProvider";
import type { Locale } from "../../i18n/locales";
import { LoginModal } from "../auth/ui/LoginModal";
import { directoryCopyFor } from "./copy";

export type SavedRouteSignInRequiredProps = Readonly<{
  routeId: string;
  locale: Locale;
  /** The `?hl=` the route was opened with, if any — it must survive the round trip. */
  hl: Locale | undefined;
}>;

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

function SignInSurface({ routeId, locale, hl }: SavedRouteSignInRequiredProps) {
  const [open, setOpen] = useState(false);
  const copy = directoryCopyFor(locale);
  return (
    <main className="flex w-full flex-col items-center px-4 py-16">
      <SignInPanel copy={copy} onSignIn={() => { setOpen(true); }} />
      <LoginModal open={open} onClose={() => { setOpen(false); }} returnTarget={savedRouteReturnTarget(routeId, hl)} />
    </main>
  );
}

/** The shared magic-link dialog reads its copy through `LocaleProvider`, so
 * the wall pins the provider even though its own copy is parameterized. */
export function SavedRouteSignInRequired(props: SavedRouteSignInRequiredProps) {
  return (
    <LocaleProvider pinned={props.hl}>
      <SignInSurface {...props} />
    </LocaleProvider>
  );
}
