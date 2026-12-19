import "../../../styles/route-detail.css";
import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { Link, useParams, useRouter } from "@tanstack/react-router";
import { Button } from "animal-island-ui-tailwind/button";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { isUnauthorized } from "../../../api/unauthorized";
import { LocaleProvider, useLocale } from "../../../i18n/LocaleProvider";
import type { Locale } from "../../../i18n/locales";
import { PageLocaleProvider, useNamedLocale } from "../../../i18n/page-locale";
import { mockSignedInUrl } from "../../../lib/auth/dev-mock-auth-url";
import { MOCK_MODE_ENABLED } from "../../../lib/auth/mock-mode-flag";
import { MainContent } from "../../../lib/MainContent";
import { LoginModal } from "../../auth/ui/LoginModal";
import { useForgetSignedInReads } from "../hooks";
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

function RouteLoadFailed() {
  const handleRetry = useRetry();
  const copy = routeDetailCopyFor(useLocale());
  return (
    <MainContent className="app-shell hero compact" aria-labelledby="route-error-title">
      <RouteErrorHeading copy={copy} />
      <RouteErrorActions copy={copy} onRetry={handleRetry} />
    </MainContent>
  );
}

/**
 * What the route shows when its read or its plan request fails. A refusal for want
 * of a signed-in account (401/403) is the sign-in page wherever it is met: at the
 * saved-routes read, or later at the plan request of a route read after the login
 * expired. Any other failure is the error page.
 */
export function RouteDetailErrorState({ error }: { readonly error?: unknown }) {
  const { routeId } = useParams({ strict: false });
  const hl = useNamedLocale();
  if (isUnauthorized(error) && routeId !== undefined) return <RouteSignInRequired routeId={routeId} hl={hl} />;
  return <PageLocaleProvider><RouteLoadFailed /></PageLocaleProvider>;
}

function RouteSkeleton() {
  const { loadingLabel } = routeDetailCopyFor(useLocale());
  return (
    <MainContent role="status" aria-label={loadingLabel} className="route-detail">
      <div className="route-skeleton route-skeleton--hero" />
      <div className="route-skeleton route-skeleton--panel" />
    </MainContent>
  );
}

export function RouteDetailPendingState() {
  return <PageLocaleProvider><RouteSkeleton /></PageLocaleProvider>;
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

function SignInActionRow({ copy, action }: Readonly<{ copy: RouteDetailCopy; action: ReactNode }>) {
  return (
    <p className="m-0 flex items-center justify-center gap-4">
      {action}
      <Link className="home-link" to="/">{copy.errorHome}</Link>
    </p>
  );
}

function SignInActions({ copy, onSignIn }: { readonly copy: RouteDetailCopy; readonly onSignIn: () => void }) {
  const button = <Button htmlType="button" type="primary" className={SIGN_IN_CTA} onClick={onSignIn}>{copy.signInCta}</Button>;
  return <SignInActionRow copy={copy} action={button} />;
}

function MockSignInActions({ copy, routeId, hl }: Readonly<{ copy: RouteDetailCopy } & SignInRequiredProps>) {
  const link = <a className="animal-btn animal-btn-primary animal-btn-middle no-underline" href={mockSignedInUrl(routeReturnTarget(routeId, hl))} data-dev-mock-signin="true">{copy.signInCta}</a>;
  return <SignInActionRow copy={copy} action={link} />;
}

function SignInPage({ copy, children }: Readonly<{ copy: RouteDetailCopy; children: ReactNode }>) {
  return (
    <MainContent className="app-shell hero compact" aria-labelledby="route-sign-in-title">
      <p className="eyebrow">Animichi</p>
      <h1 id="route-sign-in-title" className={SIGN_IN_TITLE}>{copy.signInTitle}</h1>
      {children}
    </MainContent>
  );
}

/** Dev-mock wrapper: the saved-route wall offers a real mock sign-in jump. */
function DevMockSignInBody(props: SignInRequiredProps) {
  const copy = routeDetailCopyFor(useLocale());
  return <SignInPage copy={copy}><MockSignInActions copy={copy} {...props} /></SignInPage>;
}

/** The page and its login dialog read one language, the provider's. */
function SignInFlow({ routeId, hl }: SignInRequiredProps) {
  const [open, setOpen] = useState(false);
  useForgetSignedInReads();
  const copy = routeDetailCopyFor(useLocale());
  const action = <SignInActions copy={copy} onSignIn={() => { setOpen(true); }} />;
  return <><SignInPage copy={copy}>{action}</SignInPage><LoginModal open={open} onClose={() => { setOpen(false); }} returnTarget={routeReturnTarget(routeId, hl)} /></>;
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
      {MOCK_MODE_ENABLED ? <DevMockSignInBody {...props} /> : <SignInFlow {...props} />}
    </LocaleProvider>
  );
}
