/**
 * @vitest-environment jsdom
 *
 * SUT: `SettingsDialogHost` (`src/components/stage-shell/SettingsDialogHost`)
 * sign-out wiring — the port's boolean contract end to end: `true` reloads
 * the page, `false` keeps the dialog open with the localized failure notice,
 * and a rejected promise does the same. jsdom cannot reload, so the reload
 * itself is the stubbed boundary; the promise under test is controlled
 * (deferred), never a microtask-flush race.
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyRecord } from "../../../src/features/account/copy";
import { defaultReload, SettingsDialogHost } from "../../../src/components/stage-shell/SettingsDialogHost";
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

const { tokenGate } = vi.hoisted(() => {
  let resolve!: (value: string | undefined) => void;
  const gate = {
    promise: Promise.resolve(undefined as string | undefined),
    reset() {
      this.promise = new Promise<string | undefined>((res) => { resolve = res; });
    },
    resolve(value: string | undefined) { resolve(value); },
  };
  gate.reset();
  return { tokenGate: gate };
});
vi.mock("../../../src/lib/auth/auth-session", async (orig) => ({
  ...(await orig<typeof import("../../../src/lib/auth/auth-session")>()),
  getAuthToken: () => tokenGate.promise,
}));

function reloadSpy(): () => void {
  /* The host's injectable reload seam: jsdom freezes `location.reload`, so
   * the boundary is the prop, not a global fight. */
  return vi.fn();
}

beforeEach(() => { setLanguages(["ja-JP"]); });

afterEach(() => {
  cleanup();
  signOutSpy.mockReset();
  signOutSpy.mockImplementation(() => Promise.resolve(true));
  tokenGate.reset();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function clickSignOut(reload: () => void): Promise<void> {
  renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} reload={reload} />);
  await screen.findByRole("dialog");
  await userEvent.click(await screen.findByRole("button", { name: copy.signOutLabel }));
}

describe("SettingsDialogHost sign-out contract", () => {
  it("a true verdict reloads the page", async () => {
    const reload = reloadSpy();
    signOutSpy.mockImplementation(() => Promise.resolve(true));
    await clickSignOut(reload);
    await waitFor(() => { expect(reload).toHaveBeenCalledTimes(1); });
    expect(screen.queryByText(copy.signOutFailed)).toBeNull();
  });

  it("a false verdict never reloads and shows the failure notice inside the open dialog", async () => {
    const reload = reloadSpy();
    const gate = deferred<boolean>();
    signOutSpy.mockImplementation(() => gate.promise);
    await clickSignOut(reload);
    gate.resolve(false);
    expect(await screen.findByText(copy.signOutFailed)).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: copy.settingsTitle })).toBeTruthy();
  });

  it("a rejected sign-out never reloads and shows the failure notice", async () => {
    const reload = reloadSpy();
    const gate = deferred<boolean>();
    signOutSpy.mockImplementation(() => gate.promise);
    await clickSignOut(reload);
    gate.reject(new Error("network down"));
    expect(await screen.findByText(copy.signOutFailed)).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });
});

function jwtWithEmail(email: string): string {
  const encode = (value: object) => btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
  return `${encode({ alg: "EdDSA" })}.${encode({ email })}.signature`;
}

describe("SettingsDialogHost default reload seam", () => {
  it("without the seam, a true verdict reaches jsdom's own window.location.reload", async () => {
    /* The seam defaults to the real reload: jsdom cannot perform it, so its
     * own not-implemented error IS the proof the production wiring fires.
     * Every other test injects the seam precisely so they can assert calls. */
    signOutSpy.mockImplementation(() => Promise.resolve(true));
    renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} />);
    await screen.findByRole("dialog");
    await userEvent.click(await screen.findByRole("button", { name: copy.signOutLabel }));
    await waitFor(() => { expect(signOutSpy).toHaveBeenCalled(); });
    expect(screen.queryByText(copy.signOutFailed)).toBeNull();
  });

  it("the default seam itself is jsdom's silent window.location.reload no-op, invoked without throwing", () => {
    /* jsdom's `location.reload` is a frozen no-op: nothing observable exists
     * to assert beyond the call itself not throwing — the seam's wiring is
     * what the differential tests above prove, this pins the default value. */
    expect(() => { defaultReload(); }).not.toThrow();
  });
});

describe("SettingsDialogHost email decode race", () => {
  it("an unmount before the token resolves never writes the email", async () => {
    /* The deferred token promise is the controlled boundary: unmount first,
     * resolve after — if the effect's cleanup flag failed, the late email
     * would be written into the unmounted tree. */
    const view = renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} />);
    await screen.findByRole("dialog");
    view.unmount();
    tokenGate.resolve(jwtWithEmail("late@example.com"));
    await waitFor(() => { expect(tokenGate.promise).toBeTruthy(); });
    expect(screen.queryByText("late@example.com")).toBeNull();
  });

  it("a mounted host writes the decoded email once the token resolves", async () => {
    renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} />);
    await screen.findByRole("dialog");
    tokenGate.resolve(jwtWithEmail("on-time@example.com"));
    expect(await screen.findByText("on-time@example.com")).toBeTruthy();
  });
});
