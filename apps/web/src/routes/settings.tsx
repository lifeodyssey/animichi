import { createFileRoute } from "@tanstack/react-router";
import { SettingsRouteView } from "../components/stage-shell/SettingsRouteView";
import { stringParam } from "../lib/search-params";
import { LocaleProvider } from "../i18n/LocaleProvider";

/** `?session=`: the conversation the visitor came from, carried in so the back
 * link returns to it instead of a fresh draft (#1337). */
function parseSettingsSearch(input: Record<string, unknown>): { readonly session?: string } {
  return { session: stringParam(input.session) };
}

export const Route = createFileRoute("/settings")({ validateSearch: parseSettingsSearch, component: SettingsRoute });

function SettingsRoute() {
  const { session } = Route.useSearch();
  return <LocaleProvider><SettingsRouteView session={session} /></LocaleProvider>;
}
