import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { makeQueryClient } from "../../../src/api/query-client";
import { LocaleProvider } from "../../../src/i18n/LocaleProvider";
import { AppRouterContext } from "../_router";

/** Render a home block inside a fresh QueryClient + i18n + router (retries off),
 * with the client it built so a case can read the cache it left behind. */
export function renderHome(ui: ReactElement) {
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  const view = render(
    <AppRouterContext>
      <QueryClientProvider client={client}>
        <LocaleProvider>{ui}</LocaleProvider>
      </QueryClientProvider>
    </AppRouterContext>,
  );
  return { client, view };
}
