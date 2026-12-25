/**
 * @vitest-environment jsdom
 *
 * SUT: `signOutReloadTarget` and the sign-out flow's session strip
 * (`src/components/stage-shell/SettingsDialogHost`) — Devin r5 thread 1.
 * `/settings?session=<owned-chat>` belongs to the account being signed out
 * of; reloading it in place feeds the next magic link a returnTarget whose
 * chat adoption can never happen, and the callback then falsely blocks
 * sign-in with "missing chats". The pure helper pins the URL decision; the
 * flow tests prove the wired seam receives the cleaned target.
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyRecord } from "../../../src/features/account/copy";
import { defaultReload, SettingsDialogHost, signOutReloadTarget } from "../../../src/components/stage-shell/SettingsDialogHost";
import { renderWithLocale, setLanguages } from "../_i18n";

const copy = copyRecord("ja");

vi.mock("../../../src/lib/auth/neon-auth", async (orig) => ({
  ...(await orig<typeof import("../../../src/lib/auth/neon-auth")>()),
  signOutSession: () => Promise.resolve(true),
}));

vi.mock("../../../src/features/auth/ui/LoginModal", () => ({ LoginModal: () => null }));
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => "authenticated" }));

beforeEach(() => { setLanguages(["ja-JP"]); });

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.pushState(null, "", "/");
});

describe("signOutReloadTarget — the signed-out session strip", () => {
  it("strips the session param from /settings?session=", () => {
    expect(signOutReloadTarget("http://localhost/settings?session=owned-123")).toBe("/settings");
  });

  it("preserves other benign search params while stripping the session", () => {
    expect(signOutReloadTarget("http://localhost/settings?session=owned-123&lang=ja")).toBe("/settings?lang=ja");
  });

  it("preserves the hash fragment through the strip — FE-T4 regression pin", () => {
    /* The differential: before FE-T4 the rebuild dropped `url.hash`, so
     * signing out of `/settings?session=…#sign-in` dumped the reader at the
     * top of the page instead of the section the dialog had scrolled them
     * to. */
    expect(signOutReloadTarget("http://localhost/settings?session=owned-123#sign-in")).toBe("/settings#sign-in");
    expect(signOutReloadTarget("http://localhost/settings?session=owned-123&lang=ja#sign-in")).toBe("/settings?lang=ja#sign-in");
  });

  it("an empty hash adds nothing to the target", () => {
    expect(signOutReloadTarget("http://localhost/settings?session=owned-123#")).toBe("/settings");
  });

  it("plain /settings reloads in place — nothing to strip", () => {
    expect(signOutReloadTarget("http://localhost/settings")).toBeNull();
  });

  it("any other route reloads in place even with a session param", () => {
    expect(signOutReloadTarget("http://localhost/chat?session=owned-123")).toBeNull();
    expect(signOutReloadTarget("http://localhost/routes")).toBeNull();
  });
});

async function clickSignOut(reload: (target?: string) => void): Promise<void> {
  renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} reload={reload} />);
  await screen.findByRole("dialog");
  await userEvent.click(await screen.findByRole("button", { name: copy.signOutLabel }));
}

describe("the sign-out flow strips the signed-out account's session", () => {
  it("signing out on /settings?session=owned-123 navigates to bare /settings instead of reloading it", async () => {
    /* The differential: without the strip this seam receives `undefined` and
     * the reload resurrects `/settings?session=owned-123` as the next magic
     * link's returnTarget. */
    window.history.pushState(null, "", "/settings?session=owned-123");
    const reload = vi.fn();
    await clickSignOut(reload);
    await waitFor(() => { expect(reload).toHaveBeenCalledTimes(1); });
    expect(reload).toHaveBeenCalledWith("/settings");
  });

  it("signing out on another route reloads in place without a target", async () => {
    window.history.pushState(null, "", "/routes");
    const reload = vi.fn();
    await clickSignOut(reload);
    await waitFor(() => { expect(reload).toHaveBeenCalledTimes(1); });
    expect(reload).toHaveBeenCalledWith(undefined);
  });

  it("signing out on bare /settings reloads in place", async () => {
    window.history.pushState(null, "", "/settings");
    const reload = vi.fn();
    await clickSignOut(reload);
    await waitFor(() => { expect(reload).toHaveBeenCalledTimes(1); });
    expect(reload).toHaveBeenCalledWith(undefined);
  });
});

describe("the default seam's navigation branch", () => {
  it("a target reaches jsdom's silent window.location.replace no-op without throwing", () => {
    /* Same observation contract as the plain-reload pin in
     * settings-dialog-host-signout: jsdom's navigation methods are frozen
     * no-ops, so the call not throwing is what the unit layer can pin — the
     * target-selection logic itself is proven by the flow tests above. */
    expect(() => { defaultReload("/settings"); }).not.toThrow();
  });
});
