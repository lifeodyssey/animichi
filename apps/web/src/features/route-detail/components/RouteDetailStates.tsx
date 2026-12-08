import "../../../styles/route-detail.css";
import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { Link, useRouter, useSearch } from "@tanstack/react-router";
import { Button } from "animal-island-ui-tailwind/button";
import { useEffect, useState } from "react";
import { LocaleProvider, useLocale } from "../../../i18n/LocaleProvider";
import { LoginModal } from "../../auth/ui/LoginModal";
import { DEFAULT_LOCALE, isLocale, type Locale } from "../../../i18n/locales";
import { routeDetailCopyFor, type RouteDetailCopy } from "../lib/copy";

/**
 * Branded error + pending states for `/routes/:id`, mirroring the anime page's
 * pattern (the caught error is never rendered — technical text must not reach
 * the user). Retry follows the official Router × Query integration: reset the
 * query error boundary on mount, then `router.invalidate()` reruns the loader.
 */
function useRetry(): () => void {
  const router = useRouter();
  const boundary = useQueryErrorResetBoundary();
  useEffect(() => {
    boundary.reset();
  }, [boundary]);
  return () => void router.invalidate();
}

function useErrorLocale(): Locale {
  const search: Readonly<Record<string, unknown>> = useSearch({ strict: false });
  const hl = search.hl;
  return typeof hl === "string" && isLocale(hl) ? hl : DEFAULT_LOCALE;
}

function RouteErrorActions({ copy, onRetry }: { readonly copy: RouteDetailCopy; readonly onRetry: () => void }) {
  return (
    <p className="m-0 flex items-center justify-center gap-4">
      <button type="button" className="home-link" onClick={onRetry}>{copy.errorRetry}</button>
      <Link className="home-link" to="/">{copy.errorHome}</Link>
    </p>
  );
}

function RouteErrorHeading({ copy }: { readonly copy: RouteDetailCopy }) {
  return (
    <>
      <p className="eyebrow">Animichi</p>
      <h1 id="route-error-title">{copy.errorTitle}</h1>
      <p className="tagline">{copy.errorBody}</p>
    </>
  );
}

export function RouteDetailErrorState() {
  const handleRetry = useRetry();
  const copy = routeDetailCopyFor(useErrorLocale());
  return (
    <main className="app-shell hero compact" aria-labelledby="route-error-title">
      <RouteErrorHeading copy={copy} />
      <RouteErrorActions copy={copy} onRetry={handleRetry} />
    </main>
  );
}

export function RouteDetailPendingState() {
  return (
    <main role="status" aria-label="Loading" className="route-detail">
      <div className="route-skeleton route-skeleton--hero" />
      <div className="route-skeleton route-skeleton--map" />
      <div className="route-skeleton route-skeleton--panel" />
    </main>
  );
}

/** Where the magic link lands after login: this very route, in the language the
 * link named (a visitor who named none returns to the route alone). */
function routeReturnTarget(routeId: string, hl: Locale | undefined): string {
  const route = `/routes/${encodeURIComponent(routeId)}`;
  return hl === undefined ? route : `${route}?hl=${hl}`;
}

interface SignInRequiredProps {
  readonly routeId: string;
  /** The `?hl=` the route was opened with, if any. */
  readonly hl: Locale | undefined;
}

/** Teal, the page's interaction colour, as the saved-route card's step button wears it:
 * two custom properties are the whole retint, the press shadow stays the library's. */
const SIGN_IN_CTA = "[--animal-bg-color:var(--color-primary)] [--animal-text-color:var(--color-primary-ink)]";

/** The shared hero's display size is a landing-page size; a sentence this long reads at a page-title size. */
const SIGN_IN_TITLE = "[font-size:1.75rem] [line-height:1.3] min-[720px]:[font-size:2.25rem]";

function SignInActions({ copy, onSignIn }: { readonly copy: RouteDetailCopy; readonly onSignIn: () => void }) {
  return (
    <p className="m-0 flex items-center justify-center gap-4">
      <Button htmlType="button" type="primary" className={SIGN_IN_CTA} onClick={onSignIn}>{copy.signInCta}</Button>
      <Link className="home-link" to="/">{copy.errorHome}</Link>
    </p>
  );
}

function SignInPage({ copy, onSignIn }: { readonly copy: RouteDetailCopy; readonly onSignIn: () => void }) {
  return (
    <main className="app-shell hero compact" aria-labelledby="route-sign-in-title">
      <p className="eyebrow">Animichi</p>
      <h1 id="route-sign-in-title" className={SIGN_IN_TITLE}>{copy.signInTitle}</h1>
      <SignInActions copy={copy} onSignIn={onSignIn} />
    </main>
  );
}

/** The page and its login dialog read one language, the provider's. */
function SignInFlow({ routeId, hl }: SignInRequiredProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SignInPage copy={routeDetailCopyFor(useLocale())} onSignIn={() => { setOpen(true); }} />
      <LoginModal open={open} onClose={() => { setOpen(false); }} returnTarget={routeReturnTarget(routeId, hl)} />
    </>
  );
}

/**
 * A route is its owner's: a visitor with no signed-in session cannot read it, so
 * the page asks them to sign in to see it, with the login at hand, in place of
 * the error page. Page, `<html lang>` and dialog share one language: the route's
 * `?hl=` when it has one, else the visitor's own choice.
 */
export function RouteSignInRequired(props: SignInRequiredProps) {
  return (
    <LocaleProvider pinned={props.hl}>
      <SignInFlow {...props} />
    </LocaleProvider>
  );
}
