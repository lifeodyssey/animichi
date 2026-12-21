/**
 * @vitest-environment jsdom
 *
 * SUT: the real route tree at `/settings` — the deep link hosts the same
 * in-place settings dialog, closing returns to the conversation it came
 * from (`?session=`, #1337), and the one-time deferred-save failure notice
 * renders exactly once (#482 residual 2).
 */
import { RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyRecord } from "../../../src/features/account/copy";
import { SAVE_FAILURE_NOTICE_KEY } from "../../../src/lib/auth/save-failure-notice";
import { getRouter } from "../../../src/router";
import { server } from "../../msw/node";
import { userSavedRoutesHandler } from "../../msw/user-routes";
import { setLanguages } from "../_i18n";

const copy = copyRecord("ja");

vi.mock("../../../src/features/auth/ui/LoginModal", () => ({ LoginModal: () => null }));

vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => "anonymous" }));

beforeEach(() => {
  setLanguages(["ja-JP"]);
  server.use(userSavedRoutesHandler);
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

async function mountSettings(search?: { session: string }) {
  const router = getRouter();
  await router.navigate({ to: "/settings", search });
  render(<RouterProvider router={router} />);
  await waitFor(() => {
    expect(router.state.location.pathname).toBe("/settings");
  });
  return router;
}

async function closeMountedDialog(router: ReturnType<typeof getRouter>) {
  await screen.findByRole("dialog", { name: copy.settingsTitle });
  const closeButton = screen.getAllByRole("button", { name: copy.closeDialog }).at(-1);
  if (!closeButton) throw new Error("close button missing");
  fireEvent.click(closeButton);
  await waitFor(() => {
    expect(router.state.location.pathname).toBe("/chat");
  });
}

describe("the mounted /settings deep link inside the real route tree", () => {
  it("lands directly in the in-place settings dialog", async () => {
    await mountSettings();
    expect(await screen.findByRole("dialog", { name: copy.settingsTitle })).toBeTruthy();
  });

  it("closing the dialog returns to the bare chat without a session", async () => {
    const router = await mountSettings();
    await closeMountedDialog(router);
    expect(router.state.location.search).toEqual({});
  });

  it("closing the dialog restores the session search param", async () => {
    const router = await mountSettings({ session: "s-1337" });
    await closeMountedDialog(router);
    expect(router.state.location.search).toEqual({ session: "s-1337" });
  });

  it("the armed deferred-save notice renders as a polite status", async () => {
    window.sessionStorage.setItem(SAVE_FAILURE_NOTICE_KEY, "1");
    await mountSettings();
    await waitFor(() => {
      expect(document.querySelectorAll("p.bg-fox-soft").length).toBe(1);
    });
    expect(document.querySelector("p.bg-fox-soft")?.getAttribute("role")).toBe("status");
  });

  it("a reload does not resurrect the consumed notice", async () => {
    window.sessionStorage.setItem(SAVE_FAILURE_NOTICE_KEY, "1");
    await mountSettings();
    await waitFor(() => {
      expect(document.querySelectorAll("p.bg-fox-soft").length).toBe(1);
    });
    cleanup();
    await mountSettings();
    await screen.findByRole("dialog", { name: copy.settingsTitle });
    expect(screen.queryByRole("status", { name: "" })?.className.includes("bg-fox-soft") ?? false).toBe(false);
    expect(document.querySelectorAll("p.bg-fox-soft").length).toBe(0);
  });

  it("without an armed notice the fox-soft notice never renders", async () => {
    await mountSettings();
    await screen.findByRole("dialog", { name: copy.settingsTitle });
    expect(document.querySelectorAll("p.bg-fox-soft").length).toBe(0);
  });
});
