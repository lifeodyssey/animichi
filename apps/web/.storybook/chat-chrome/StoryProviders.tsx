import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterContextProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { LocaleProvider, useSetLocale } from "../../src/i18n/LocaleProvider";
import { isLocale } from "../../src/i18n/locales";
import type { Locale } from "../../src/i18n/locales";

const root = createRootRoute();
const routeTree = root.addChildren([
  createRoute({ getParentRoute: () => root, path: "/" }),
  createRoute({ getParentRoute: () => root, path: "/chat" }),
  createRoute({ getParentRoute: () => root, path: "/settings" }),
  createRoute({ getParentRoute: () => root, path: "/privacy" }),
  createRoute({ getParentRoute: () => root, path: "/terms" }),
  createRoute({ getParentRoute: () => root, path: "/anime/$bangumiId" }),
]);

function storyRouter() {
  const history = createMemoryHistory({ initialEntries: ["/chat?session=storybook"] });
  return createRouter({ routeTree, history });
}

function storyQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
}

function localeOf(value: unknown): Locale {
  return typeof value === "string" && isLocale(value) ? value : "ja";
}

function LocaleSync({ locale }: Readonly<{ locale: Locale }>) {
  const setLocale = useSetLocale();
  useEffect(() => { setLocale(locale); }, [locale, setLocale]);
  return null;
}

/** The workshop's shared mount context: a memory router (links resolve without
 * a real navigation), a hermetic query client, and the locale toolbar synced
 * into the single provider the stories read. */
export function StoryProviders({ locale, children }: Readonly<{ locale: unknown; children: ReactNode }>) {
  const [router] = useState(storyRouter);
  const [queryClient] = useState(storyQueryClient);
  const content = <LocaleProvider><LocaleSync locale={localeOf(locale)} />{children}</LocaleProvider>;
  return <RouterContextProvider router={router}><QueryClientProvider client={queryClient}>{content}</QueryClientProvider></RouterContextProvider>;
}
