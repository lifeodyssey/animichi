/**
 * @vitest-environment jsdom
 *
 * SUT: `SavedRouteLibraryHost` (`src/components/stage-shell/SavedRouteLibraryHost`)
 * — the composition layer of `/routes`: the `useMyRoutes` read against the
 * contract-typed MSW swimlane, the guest sign-in posture, and the states
 * handed down to the pure view. The login modal module is stubbed at the
 * boundary (it is the legacy 3rd-gen surface scheduled for FE-T4).
 */
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { server } from "../../msw/node";
import { userSavedRoutesHandler, userSavedRoutesOutageHandler } from "../../msw/user-routes";
import { copyRecord } from "../../../src/features/account/copy";
import { SavedRouteLibraryHost } from "../../../src/components/stage-shell/SavedRouteLibraryHost";
import { renderWithLocale as renderInLocale, setLanguages } from "../_i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import { makeQueryClient } from "../../../src/api/query-client";
import type { ReactElement } from "react";

/** A fresh query client per render, so reads never leak across cases. */
function renderWithLocale(ui: ReactElement) {
  return renderInLocale(<QueryClientProvider client={makeQueryClient()}>{ui}</QueryClientProvider>);
}

const copy = copyRecord("ja");

vi.mock("../../../src/features/auth/ui/LoginModal", () => ({
  LoginModal: ({ open }: Readonly<{ open: boolean }>) => (open ? <div data-testid="login-modal" /> : null),
}));

let mockStatus: "pending" | "authenticated" | "anonymous" = "anonymous";
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => mockStatus }));

afterEach(() => {
  cleanup();
  mockStatus = "anonymous";
  setLanguages(["ja-JP"]);
});

describe("SavedRouteLibraryHost states", () => {
  it("renders the saved routes the users service answers", async () => {
    mockStatus = "authenticated";
    server.use(userSavedRoutesHandler);
    renderWithLocale(<SavedRouteLibraryHost />);
    expect(await screen.findByText("Suga Shrine loop")).toBeTruthy();
    expect(screen.getByText("Hida Furukawa walk")).toBeTruthy();
  });

  it("renders the retry state when the read fails, and the retry rereads", async () => {
    mockStatus = "authenticated";
    server.use(userSavedRoutesOutageHandler);
    renderWithLocale(<SavedRouteLibraryHost />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    server.use(userSavedRoutesHandler);
    await userEvent.click(screen.getByRole("button", { name: copy.retryLabel }));
    expect(await screen.findByText("Suga Shrine loop")).toBeTruthy();
  });

  it("an anonymous visitor sees the sign-in prompt, not the read's noise", async () => {
    /* No Neon Auth base is configured in the unit lane, so auth resolves
     * anonymous deterministically and the prompt replaces the read lifecycle. */
    server.use(userSavedRoutesOutageHandler);
    renderWithLocale(<SavedRouteLibraryHost />);
    expect(await screen.findByText(copy.signedOutTitle)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the sign-in trigger opens the login disclosure", async () => {
    server.use(userSavedRoutesOutageHandler);
    renderWithLocale(<SavedRouteLibraryHost />);
    await screen.findByText(copy.signedOutTitle);
    await userEvent.click(screen.getByRole("button", { name: copy.signInLabel }));
    expect(screen.getByTestId("login-modal")).toBeTruthy();
  });
});
