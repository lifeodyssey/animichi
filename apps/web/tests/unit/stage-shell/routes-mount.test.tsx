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
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyRecord } from "../../../src/features/account/copy";
import { shellCopyRecord } from "../../../src/components/stage-shell/shell-copy";
import { getRouter } from "../../../src/router";
import { server } from "../../msw/node";
import { USER_SAVED_ROUTES_URL, userSavedRoutesHandler } from "../../msw/user-routes";
import { setLanguages } from "../_i18n";

const copy = copyRecord("ja");
const shell = shellCopyRecord("ja");

vi.mock("../../../src/features/auth/ui/LoginModal", () => ({ LoginModal: () => null }));

let mockStatus: "pending" | "authenticated" | "anonymous" = "anonymous";
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => mockStatus }));

beforeEach(() => {
  setLanguages(["ja-JP"]);
  /* A language pill writes its choice to localStorage; without this the next
   * test in the file adopts zh and its ja assertions lie. */
  window.localStorage.clear();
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
    /* The library inside the one main landmark — the sidebar's 進行中のしおり
     * list resumes the same route, so the row is read where the page owns it. */
    expect(await within(screen.getByRole("main")).findByText("Suga Shrine loop")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: shell.settingsOpen }).length).toBeGreaterThan(0);
    const navLinks = screen.getAllByRole("link", { name: shell.navRoutes });
    expect(navLinks.every((link) => link.getAttribute("aria-current") === "page")).toBe(true);
    /* Exactly one main landmark on the mounted page: the shell owns it, the
     * library is its labelled section — a second main is an axe violation. */
    expect(document.querySelectorAll("main").length).toBe(1);
  });

  it("guests see the signed-out posture while the shell still mounts", async () => {
    await mountAtRoutes();
    expect(await screen.findByText(copy.signedOutHint)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: shell.settingsOpen }).length).toBeGreaterThan(0);
  });

  it("the settings dialog opens in place, and its language switch live-updates shell chrome and library alike", async () => {
    /* One continuous visit: the trigger must not navigate away, and — the
     * whole point of the single `LocaleProvider` on `_stage` — the language
     * pill inside the dialog must repaint the shell chrome and the library
     * content together. A nested provider on the page would freeze the
     * library while the chrome around it switched. */
    mockStatus = "authenticated";
    const router = await mountAtRoutes();
    await within(screen.getByRole("main")).findByText("Suga Shrine loop");
    const zhCopy = copyRecord("zh");
    const zhShell = shellCopyRecord("zh");
    const trigger = screen.getAllByRole("button", { name: shell.settingsOpen })[0];
    if (!trigger) throw new Error("settings trigger missing");
    fireEvent.click(trigger);
    expect(await screen.findByRole("dialog", { name: copy.settingsTitle })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/routes");
    const dialog = screen.getByRole("dialog", { name: copy.settingsTitle });
    fireEvent.click(await within(dialog).findByRole("button", { name: "中文" }));
    /* The dialog itself lives inside the one provider: the library copy
     * behind it has already switched, but a modal dialog makes its backdrop
     * inert, so the chrome assertions run after closing — the same surface
     * the visitor reads. */
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
    expect((await screen.findAllByRole("link", { name: zhShell.navRoutes })).length).toBeGreaterThan(0);
    expect(await screen.findByRole("heading", { name: zhCopy.routesTitle })).toBeTruthy();
    /* The journal cards speak the switched language too: the zh status tag
     * replaces the ja one on the same surface. */
    expect((await screen.findAllByText(zhCopy.stageSaved)).length).toBeGreaterThan(0);
  });
});

describe("the anonymous /routes posture", () => {
  it("never fires the saved-routes read for a guest", async () => {
    const hits: string[] = [];
    server.use(http.get(USER_SAVED_ROUTES_URL, () => {
      hits.push("hit");
      return HttpResponse.json({ saved_routes: [] });
    }));
    await mountAtRoutes();
    expect(await screen.findByText(copy.signedOutHint)).toBeTruthy();
    expect(await screen.findByText(copy.signedOutTitle)).toBeTruthy();
    expect(hits).toEqual([]);
  });
});
