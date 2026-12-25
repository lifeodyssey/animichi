import { Outlet, createFileRoute } from "@tanstack/react-router";
import { StageShellHost } from "../components/stage-shell/StageShellHost";
import { LocaleProvider } from "../i18n/LocaleProvider";
import { DEFAULT_LOCALE, LOCALES, type Locale } from "../i18n/locales";

/** `?hl=` is the one language pin the nested workbench surfaces share; the
 * single provider + shell own the locale landmark and the persistent map
 * slot for every child. The loader exists so SSR renders `<html lang>` in
 * the pinned language even on loader-less `/chat` and `/routes`. */
function parseStageSearch(search: Record<string, unknown>): { readonly hl?: Locale } {
  const hl = search.hl;
  return typeof hl === "string" && (LOCALES as readonly string[]).includes(hl) ? { hl: hl as Locale } : {};
}

export const Route = createFileRoute("/_stage")({
  validateSearch: parseStageSearch,
  loaderDeps: ({ search }) => ({ hl: search.hl }),
  loader: ({ deps }) => ({ locale: deps.hl ?? DEFAULT_LOCALE }),
  component: StageLayout,
});

function StageLayout() {
  return <LocaleProvider pinned={Route.useSearch().hl}><StageShellHost><Outlet /></StageShellHost></LocaleProvider>;
}
