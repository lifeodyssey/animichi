import { Outlet, createFileRoute } from "@tanstack/react-router";
import { StageShellHost } from "../components/stage-shell/StageShellHost";
import { LocaleProvider } from "../i18n/LocaleProvider";
import { LOCALES, type Locale } from "../i18n/locales";

/** `?hl=` is the one language pin the nested workbench surfaces share; child
 * validators merge their own keys on top. The single provider + single shell
 * here own the locale landmark and the persistent map slot for every child. */
function parseStageSearch(search: Record<string, unknown>): { readonly hl?: Locale } {
  const hl = search.hl;
  return typeof hl === "string" && (LOCALES as readonly string[]).includes(hl) ? { hl: hl as Locale } : {};
}

export const Route = createFileRoute("/_stage")({ validateSearch: parseStageSearch, component: StageLayout });

function StageLayout() {
  return (
    <LocaleProvider pinned={Route.useSearch().hl}>
      <StageShellHost>
        <Outlet />
      </StageShellHost>
    </LocaleProvider>
  );
}
