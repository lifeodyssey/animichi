import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRouteHead } from "../../../src/features/seo/head";
import { SITE_NAME, SITE_TITLE } from "../../../src/features/seo/site";
import { LOCALES, type Locale } from "../../../src/i18n/locales";
import * as ChatRouteModule from "../../../src/routes/chat";
import { Route as SettingsRoute } from "../../../src/routes/settings";
import { Route as PrivacyRoute } from "../../../src/routes/privacy";
import { Route as TermsRoute } from "../../../src/routes/terms";
import { Route as AuthCallbackRoute } from "../../../src/routes/auth/callback";
import { Route as SavedRouteDetailRoute } from "../../../src/routes/routes/$routeId";

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * SUT: `head()` wiring on the six user-facing routes (`/chat`, `/settings`,
 * `/privacy`, `/terms`, `/auth/callback`, `/routes/$routeId`).
 * Guards that every route emits a distinct localized `{ title }` via `buildRouteHead`,
 * `/chat` preserves its single-export bundle-splitting rule, and `/routes/$routeId`
 * handles signed-in, signed-out, and pending states without leaking private titles.
 */
describe("static route head wiring", () => {
  const staticRoutes = [
    { path: "/chat", key: "chat" as const, route: ChatRouteModule.Route },
    { path: "/settings", key: "settings" as const, route: SettingsRoute },
    { path: "/privacy", key: "privacy" as const, route: PrivacyRoute },
    { path: "/terms", key: "terms" as const, route: TermsRoute },
    { path: "/auth/callback", key: "authCallback" as const, route: AuthCallbackRoute },
  ];

  it.each(staticRoutes)("$path wires head() to buildRouteHead($key)", ({ key, route }) => {
    vi.stubGlobal("navigator", undefined);
    const result = route.options.head?.({} as never);
    expect(result).toEqual(buildRouteHead(key));
    expect(result).not.toEqual({ meta: [{ title: SITE_TITLE }] });
  });

  it("keeps apps/web/src/routes/chat.tsx exporting only Route for bundle splitting", () => {
    expect(Object.keys(ChatRouteModule)).toEqual(["Route"]);
  });
});

describe("/routes/$routeId head wiring", () => {
  it("emits '<saved route title> | Animichi' when signed in", () => {
    const result = SavedRouteDetailRoute.options.head?.({
      loaderData: { locale: "ja", now: "2026-12-19T00:00:00.000Z", signedIn: true, routeTitle: "Suga Shrine loop" },
    } as never);
    expect(result).toEqual({ meta: [{ title: `Suga Shrine loop | ${SITE_NAME}` }] });
  });

  it.each(LOCALES)("emits the localized saved-route fallback when signed out in %s", (locale: Locale) => {
    const result = SavedRouteDetailRoute.options.head?.({
      loaderData: { locale, now: "2026-12-19T00:00:00.000Z", signedIn: false },
    } as never);
    expect(result).toEqual(buildRouteHead("savedRoute", { locale }));
  });

  it("emits the localized fallback when loaderData is pending (undefined)", () => {
    vi.stubGlobal("navigator", { languages: ["en-US"] });
    const result = SavedRouteDetailRoute.options.head?.({ loaderData: undefined } as never);
    expect(result).toEqual(buildRouteHead("savedRoute", { locale: "en" }));
  });
});
