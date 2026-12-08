import { createFileRoute } from "@tanstack/react-router";
import { TermsOfService } from "../components/legal/TermsOfService";
import { LocaleProvider } from "../i18n/LocaleProvider";

export const Route = createFileRoute("/terms")({ component: TermsRoute });

function TermsRoute() {
  return <LocaleProvider><TermsOfService /></LocaleProvider>;
}
