import { useDict } from "../i18n/LocaleProvider";
import { PageLocaleProvider } from "../i18n/page-locale";
import { StandalonePage } from "./StandalonePage";

function RootErrorPage() {
  return <StandalonePage titleId="root-error-title" {...useDict().rootError} />;
}

/**
 * Branded root error boundary: the last-resort catch-all above every route.
 * Like the branded 404 it never renders the caught error — technical text
 * (env vars, upstream messages, stack traces) must not reach the user.
 */
export function RootError() {
  return <PageLocaleProvider><RootErrorPage /></PageLocaleProvider>;
}
