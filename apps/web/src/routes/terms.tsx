import { createFileRoute } from "@tanstack/react-router";
import { TermsOfService } from "../components/legal/TermsOfService";
import { buildRouteHead } from "../features/seo/head";
import { LocaleProvider } from "../i18n/LocaleProvider";

export const Route = createFileRoute("/terms")({
  head: () => buildRouteHead("terms"),
  component: TermsRoute,
});

function TermsRoute() {
  return <LocaleProvider><TermsOfService /></LocaleProvider>;
}
