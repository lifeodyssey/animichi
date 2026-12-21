/**
 * @vitest-environment jsdom
 *
 * SUT: `SavedRouteLibraryHost` auth gating (`src/components/stage-shell/SavedRouteLibraryHost`)
 * — the production lifecycle the review caught: `useAuthStatus` starts at
 * `"pending"` and settles later, so the mock here reproduces the real hook
 * faithfully (pending first, settling on a deferred promise the test owns).
 * The contract under test: ZERO `listSavedRoutes` requests while pending,
 * and the correct single posture after settling — none for a guest, exactly
 * one for a signed-in visitor.
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { server } from "../../msw/node";
import { USER_SAVED_ROUTES_URL } from "../../msw/user-routes";
import { copyRecord } from "../../../src/features/account/copy";
import { SavedRouteLibraryHost } from "../../../src/components/stage-shell/SavedRouteLibraryHost";
import { makeQueryClient } from "../../../src/api/query-client";
import { renderWithLocale as renderInLocale, setLanguages } from "../_i18n";

const copy = copyRecord("ja");

/** The deferred auth verdict the test owns: the mocked hook starts pending
 * and settles exactly when the test resolves this gate, mirroring the real
 * `useAuthStatus` lifecycle in `lib/auth/session`. */
const { authGate } = vi.hoisted(() => {
  let resolve!: (value: "authenticated" | "anonymous") => void;
  const gate = {
    promise: Promise.resolve("anonymous" as "authenticated" | "anonymous"),
    reset() {
      this.promise = new Promise<"authenticated" | "anonymous">((res) => { resolve = res; });
    },
    resolve(value: "authenticated" | "anonymous") { resolve(value); },
  };
  gate.reset();
  return { authGate: gate };
});

vi.mock("../../../src/lib/auth/session", async () => {
  const React = await import("react");
  return {
    useAuthStatus: () => {
      const [status, setStatus] = React.useState<"pending" | "authenticated" | "anonymous">("pending");
      React.useEffect(() => {
        let active = true;
        void authGate.promise.then((next) => { if (active) setStatus(next); });
        return () => { active = false; };
      }, []);
      return status;
    },
  };
});

vi.mock("../../../src/features/auth/ui/LoginModal", () => ({
  LoginModal: () => null,
}));

function renderWithLocale(ui: ReactElement) {
  return renderInLocale(<QueryClientProvider client={makeQueryClient()}>{ui}</QueryClientProvider>);
}

function countSavedRouteReads(): { hits: string[] } {
  const hits: string[] = [];
  server.use(http.get(USER_SAVED_ROUTES_URL, () => {
    hits.push("hit");
    return HttpResponse.json({ saved_routes: [] });
  }));
  return { hits };
}

beforeEach(() => {
  setLanguages(["ja-JP"]);
  authGate.reset();
});

afterEach(() => {
  cleanup();
});

describe("SavedRouteLibraryHost auth transitions", () => {
  it("pending to anonymous: loading while unsettled, sign-in prompt after, and never a single read", async () => {
    const { hits } = countSavedRouteReads();
    renderWithLocale(<SavedRouteLibraryHost />);
    /* While auth is pending the posture is loading — not the guest prompt,
     * which would flash for a visitor who is actually signed in. */
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.queryByText(copy.signedOutTitle)).toBeNull();
    authGate.resolve("anonymous");
    expect(await screen.findByText(copy.signedOutTitle)).toBeTruthy();
    expect(hits).toEqual([]);
  });

  it("pending to authenticated: zero reads while unsettled, exactly one after, rows render", async () => {
    const { hits } = countSavedRouteReads();
    renderWithLocale(<SavedRouteLibraryHost />);
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(hits).toEqual([]);
    authGate.resolve("authenticated");
    await waitFor(() => { expect(hits).toHaveLength(1); });
    /* The empty fixture renders the empty library state with its /chat CTA,
     * proving the read's outcome flows into the view. */
    expect(await screen.findByRole("link", { name: copy.beginPilgrimage })).toBeTruthy();
    expect(screen.queryByText(copy.signedOutTitle)).toBeNull();
  });
});
