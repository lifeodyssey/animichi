/**
 * @vitest-environment jsdom
 *
 * SUT: the real route tree at `/routes` — `_stage` layout ×
 * `_stage/routes/index` page composition — mounted through the actual
 * router. The wiring tests pin code shapes; this file asserts what a
 * browser would see: the persistent shell chrome around the saved-route
 * library, and the settings trigger opening in place.
 */
import { RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyRecord } from "../../../src/features/account/copy";
import { shellCopyRecord } from "../../../src/components/stage-shell/shell-copy";
import { getRouter } from "../../../src/router";
import { server } from "../../msw/node";
import { userSavedRoutesHandler } from "../../msw/user-routes";
import { setLanguages } from "../_i18n";

const copy = copyRecord("ja");
const shell = shellCopyRecord("ja");

vi.mock("../../../src/features/auth/ui/LoginModal", () => ({ LoginModal: () => null }));

let mockStatus: "pending" | "authenticated" | "anonymous" = "anonymous";
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => mockStatus }));

beforeEach(() => {
  setLanguages(["ja-JP"]);
  server.use(userSavedRoutesHandler);
});

afterEach(() => {
  cleanup();
  mockStatus = "anonymous";
});

async function mountAtRoutes() {
  const router = getRouter();
  await router.navigate({ to: "/routes" });
  render(<RouterProvider router={router} />);
  await waitFor(() => {
    expect(router.state.location.pathname).toBe("/routes");
  });
  return router;
}

describe("the mounted /routes page inside the real route tree", () => {
  it("renders the persistent shell chrome around the saved-route library", async () => {
    mockStatus = "authenticated";
    await mountAtRoutes();
    expect(await screen.findByText("Suga Shrine loop")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: shell.settingsOpen }).length).toBeGreaterThan(0);
    const navLinks = screen.getAllByRole("link", { name: shell.navRoutes });
    expect(navLinks.every((link) => link.getAttribute("aria-current") === "page")).toBe(true);
  });

  it("guests see the signed-out posture while the shell still mounts", async () => {
    await mountAtRoutes();
    expect(await screen.findByText(copy.signedOutHint)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: shell.settingsOpen }).length).toBeGreaterThan(0);
  });

  it("the settings trigger opens the in-place dialog over the live library", async () => {
    mockStatus = "authenticated";
    const router = await mountAtRoutes();
    await screen.findByText("Suga Shrine loop");
    const trigger = screen.getAllByRole("button", { name: shell.settingsOpen })[0];
    if (!trigger) throw new Error("settings trigger missing");
    fireEvent.click(trigger);
    expect(await screen.findByRole("dialog", { name: copy.settingsTitle })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/routes");
  });
});
