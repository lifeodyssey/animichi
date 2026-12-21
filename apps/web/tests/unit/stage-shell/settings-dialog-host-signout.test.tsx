/**
 * @vitest-environment jsdom
 *
 * SUT: `SettingsDialogHost` (`src/components/stage-shell/SettingsDialogHost`)
 * sign-out wiring — with a configured Neon auth base the control drives the
 * SDK client's `signOut`, and the email decode never writes state after the
 * host unmounted (the effect's cleanup flag, the #1009-style one-way flow).
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyRecord } from "../../../src/features/account/copy";
import { SettingsDialogHost } from "../../../src/components/stage-shell/SettingsDialogHost";
import { renderWithLocale, setLanguages } from "../_i18n";

const copy = copyRecord("ja");

const { signOutSpy } = vi.hoisted(() => ({ signOutSpy: vi.fn(() => Promise.resolve(true)) }));
vi.mock("../../../src/lib/auth/neon-auth", async (orig) => ({
  ...(await orig<typeof import("../../../src/lib/auth/neon-auth")>()),
  signOutSession: () => signOutSpy(),
}));

vi.mock("../../../src/features/auth/ui/LoginModal", () => ({
  LoginModal: () => null,
}));

vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => "authenticated" }));

const { mockToken } = vi.hoisted(() => ({ mockToken: { current: undefined as string | undefined } }));
vi.mock("../../../src/lib/auth/auth-session", async (orig) => ({
  ...(await orig<typeof import("../../../src/lib/auth/auth-session")>()),
  getAuthToken: () => Promise.resolve(mockToken.current),
}));

beforeEach(() => { setLanguages(["ja-JP"]); });

afterEach(() => {
  cleanup();
  signOutSpy.mockClear();
  mockToken.current = undefined;
  window.sessionStorage.clear();
  window.localStorage.clear();
});

function jwtWithEmail(email: string): string {
  const encode = (value: object) => btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
  return `${encode({ alg: "EdDSA" })}.${encode({ email })}.signature`;
}

describe("SettingsDialogHost sign-out wiring", () => {
  it("the sign-out control drives the auth port's sign-out", async () => {
    renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} />);
    await screen.findByRole("dialog");
    await userEvent.click(await screen.findByRole("button", { name: copy.signOutLabel }));
    await waitFor(() => { expect(signOutSpy).toHaveBeenCalledTimes(1); });
  });

  it("an unmount before the token resolves never writes the email", async () => {
    mockToken.current = jwtWithEmail("late@example.com");
    const view = renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} />);
    /* Unmount synchronously — before any act flush can resolve the token —
     * so the decode lands strictly after the cleanup flag flipped. */
    view.unmount();
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByText("late@example.com")).toBeNull();
  });
});
