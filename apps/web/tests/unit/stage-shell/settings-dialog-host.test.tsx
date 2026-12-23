/**
 * @vitest-environment jsdom
 *
 * SUT: `SettingsDialogHost` (`src/components/stage-shell/SettingsDialogHost`)
 * — the composition layer wiring: locale flows down, the credential panel
 * state maps onto the dialog's status vocabulary, the theme switcher
 * persists + stamps, and the account postures render. The legacy login
 * modal module is stubbed at the boundary (FE-T4 retires it).
 */
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyRecord } from "../../../src/features/account/copy";
import { THEME_STORAGE_KEY } from "../../../src/features/config/lib/theme-storage";
import { SettingsDialogHost } from "../../../src/components/stage-shell/SettingsDialogHost";
import { renderWithLocale, setLanguages } from "../_i18n";

const copy = copyRecord("ja");

vi.mock("../../../src/features/auth/ui/LoginModal", () => ({
  LoginModal: ({ open }: Readonly<{ open: boolean }>) => (open ? <div data-testid="login-modal" /> : null),
}));

let mockStatus: "pending" | "authenticated" | "anonymous" = "anonymous";
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => mockStatus }));

const { mockToken } = vi.hoisted(() => ({ mockToken: { current: undefined as string | undefined } }));
vi.mock("../../../src/lib/auth/auth-session", async (orig) => ({
  ...(await orig<typeof import("../../../src/lib/auth/auth-session")>()),
  getAuthToken: () => Promise.resolve(mockToken.current),
}));

beforeEach(() => { setLanguages(["ja-JP"]); });

afterEach(() => {
  cleanup();
  mockStatus = "anonymous";
  mockToken.current = undefined;
  window.sessionStorage.clear();
  window.localStorage.clear();
  delete document.documentElement.dataset.palette;
  delete document.documentElement.dataset.appearance;
  delete document.documentElement.dataset.theme;
});

function openHost() {
  renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} />);
}

async function expandByok(): Promise<void> {
  await userEvent.click(screen.getByRole("button", { name: new RegExp(copy.byokEditLabel, "u") }));
}

describe("SettingsDialogHost wiring", () => {
  it("renders the dialog with the locale copy and no key by default", async () => {
    openHost();
    expect(await screen.findByRole("dialog", { name: copy.settingsTitle })).toBeTruthy();
    expect(screen.getByText(copy.noKeyYet)).toBeTruthy();
  });

  it("a palette choice persists through the adapter and stamps the document", async () => {
    openHost();
    await screen.findByRole("dialog");
    await userEvent.click(screen.getByRole("button", { name: copy.paletteSora }));
    expect(document.documentElement.dataset.palette).toBe("sora");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toContain("sora");
  });

  it("an appearance choice stamps the dark attribute", async () => {
    openHost();
    await screen.findByRole("dialog");
    await userEvent.click(screen.getByRole("button", { name: copy.appearanceDark }));
    expect(document.documentElement.dataset.appearance).toBe("dark");
  });

});

describe("SettingsDialogHost account and credential wiring", () => {
  it("guest posture shows the sign-in trigger opening the login disclosure", async () => {
    openHost();
    await screen.findByRole("dialog");
    await userEvent.click(screen.getByRole("button", { name: copy.signInLabel }));
    expect(screen.getByTestId("login-modal")).toBeTruthy();
  });

  it("pending auth renders the checking posture", async () => {
    mockStatus = "pending";
    openHost();
    await screen.findByRole("dialog");
    expect(screen.getByText(copy.checkingAuth)).toBeTruthy();
  });

  it("signed-in auth renders the account posture with the sign-out control", async () => {
    mockStatus = "authenticated";
    openHost();
    await screen.findByRole("dialog");
    expect(await screen.findByRole("button", { name: copy.signOutLabel })).toBeTruthy();
  });

  it("saving without a key surfaces the validation failure inside the slot", async () => {
    /* Save validation is part of the signed-in write flow (thread 1 locks
     * entry for anyone else), so the host is authenticated here. */
    mockStatus = "authenticated";
    openHost();
    await screen.findByRole("dialog");
    await expandByok();
    await userEvent.click(screen.getByRole("button", { name: copy.saveKeyLabel }));
    expect((await screen.findAllByRole("alert")).length).toBeGreaterThan(0);
  });

  it("the visibility toggle flips the input type end to end", async () => {
    openHost();
    await screen.findByRole("dialog");
    await expandByok();
    const input = screen.getByLabelText<HTMLInputElement>(copy.apiKeyLabel);
    expect(input.type).toBe("password");
    await userEvent.click(screen.getByRole("button", { name: copy.showKeyLabel }));
    expect((screen.getByLabelText<HTMLInputElement>(copy.apiKeyLabel)).type).toBe("text");
  });

  it("closed renders nothing", () => {
    renderWithLocale(<SettingsDialogHost open={false} onOpenChange={() => undefined} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("locale switching flows through the language pills", async () => {
    openHost();
    await screen.findByRole("dialog");
    await userEvent.click(screen.getByRole("button", { name: "中文" }));
    expect(window.localStorage.getItem("animichi-locale")).toBe("zh");
  });
});

function jwtPayload(payload: object): string {
  const encode = (value: object) => btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
  return `${encode({ alg: "EdDSA" })}.${encode(payload)}.signature`;
}

function jwtWithEmail(email: string): string {
  return jwtPayload({ email });
}

describe("SettingsDialogHost credential states", () => {
  it("a stored credential renders the stored summary end to end", async () => {
    window.sessionStorage.setItem("animichi.byok.config", JSON.stringify({ provider: "anthropic", apiKey: "sk-test", model: "claude-sonnet-4-5" }));
    openHost();
    await screen.findByRole("dialog");
    expect(await screen.findByText(copy.keyStoredUntested)).toBeTruthy();
    expect(screen.getByRole("button", { name: copy.clearKeyLabel }).tabIndex).not.toBe(-1);
  });

  it("a non-ASCII key surfaces the invalid-character validation", async () => {
    mockStatus = "authenticated";
    openHost();
    await screen.findByRole("dialog");
    await expandByok();
    await userEvent.type(screen.getByLabelText(copy.apiKeyLabel), "キー");
    await userEvent.click(screen.getByRole("button", { name: copy.saveKeyLabel }));
    expect((await screen.findAllByText(copy.errorKeyInvalid)).length).toBeGreaterThan(0);
  });

  it("clearing a stored credential returns the panel to the empty posture", async () => {
    window.sessionStorage.setItem("animichi.byok.config", JSON.stringify({ provider: "gemini", apiKey: "gk-test", model: "gemini-2.5-flash" }));
    openHost();
    await screen.findByRole("dialog");
    await userEvent.click(screen.getByRole("button", { name: copy.clearKeyLabel }));
    expect(await screen.findByText(copy.noKeyYet)).toBeTruthy();
  });
});

describe("SettingsDialogHost account identity", () => {
  it("decodes the signed-in email off the session JWT", async () => {
    mockStatus = "authenticated";
    mockToken.current = jwtWithEmail("pilgrim@example.com");
    openHost();
    expect(await screen.findByText("pilgrim@example.com")).toBeTruthy();
  });

  it("a token without an email claim renders the generic marker", async () => {
    mockStatus = "authenticated";
    /* A JWT whose payload carries no `email` claim at all — built as the
     * payload itself rather than by string surgery on an empty-email token. */
    mockToken.current = jwtPayload({ sub: "dev-mock-user" });
    openHost();
    await screen.findByRole("dialog");
    expect(await screen.findByText(copy.signedInAs)).toBeTruthy();
  });
});
