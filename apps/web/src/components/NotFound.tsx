import { useDict } from "../i18n/LocaleProvider";
import { PageLocaleProvider } from "../i18n/page-locale";
import { StandalonePage } from "./StandalonePage";

function NotFoundPage() {
  return <StandalonePage titleId="not-found-title" title="404" {...useDict().notFound} />;
}

/** The branded 404, in the language of its link or else the visitor's. */
export function NotFound() {
  return <PageLocaleProvider><NotFoundPage /></PageLocaleProvider>;
}
