/**
 * @vitest-environment jsdom
 *
 * SUT: `SettingsDialog` (`src/features/account/SettingsDialog`) — the account
 * postures, the sign-out failure notice, the legal links every mobile
 * visitor needs (a phone handed straight to `/chat` never sees the doorway
 * footer, so settings is their only path to `/terms` and `/privacy`), and
 * the Clear control's visibility contract (driven by the persisted key, not
 * the transient validation status).
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsDialog } from "../../../src/features/account/SettingsDialog";
import type { SettingsDialogProps } from "../../../src/features/account/SettingsDialog";
import { copyRecord } from "../../../src/features/account/copy";
import { AppRouterContext } from "../_router";

const copy = copyRecord("ja");

afterEach(cleanup);

function makeProps(overrides: Partial<SettingsDialogProps> = {}): SettingsDialogProps {
  return {
    open: true,
    onOpenChange: vi.fn(),
    copy,
    byok: {
      form: { provider: "openai-compatible", apiKey: "", model: "", baseUrl: "" },
      status: { kind: "none" },
      hasSavedKey: false,
      testing: false,
      showKey: false,
      keyErrorKey: null,
      onProvider: vi.fn(),
      onApiKey: vi.fn(),
      onModel: vi.fn(),
      onBaseUrl: vi.fn(),
      onToggleShowKey: vi.fn(),
      onSave: vi.fn(),
      onClear: vi.fn(),
    },
    theme: { palette: "torii", appearance: "system", onPalette: vi.fn(), onAppearance: vi.fn() },
    language: { locale: "ja", onLocale: vi.fn() },
    account: { view: { kind: "guest" } },
    ...overrides,
  };
}

function patchByok(props: SettingsDialogProps, patch: Partial<SettingsDialogProps["byok"]>): SettingsDialogProps {
  return { ...props, byok: { ...props.byok, ...patch } };
}

describe("SettingsDialog account postures", () => {
  it("guest renders the sign-in trigger reporting upward", async () => {
    const onSignIn = vi.fn();
    render(<AppRouterContext><SettingsDialog {...makeProps({ account: { view: { kind: "guest" }, onSignIn } })} /></AppRouterContext>);
    await userEvent.click(screen.getByRole("button", { name: copy.signInLabel }));
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it("signed-in renders the account label and sign-out reporting upward", async () => {
    const onSignOut = vi.fn();
    const account = { view: { kind: "signed_in", label: "kitsune@example.jp" } as const, onSignOut };
    render(<AppRouterContext><SettingsDialog {...makeProps({ account })} /></AppRouterContext>);
    expect(screen.getByText("kitsune@example.jp")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: copy.signOutLabel }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("signed-in without an email renders the generic marker only", () => {
    const account = { view: { kind: "signed_in", label: undefined } as const };
    render(<AppRouterContext><SettingsDialog {...makeProps({ account })} /></AppRouterContext>);
    expect(screen.getByText(copy.signedInAs)).toBeTruthy();
  });

  it("pending renders the checking status and no actions", () => {
    render(<AppRouterContext><SettingsDialog {...makeProps({ account: { view: { kind: "pending" } } })} /></AppRouterContext>);
    expect(screen.getByText(copy.checkingAuth)).toBeTruthy();
    expect(screen.queryByRole("button", { name: copy.signInLabel })).toBeNull();
  });

  it("a failed sign-out renders the localized failure notice as an alert", () => {
    render(<AppRouterContext><SettingsDialog {...makeProps({ account: { view: { kind: "signed_in", label: "p@e.com" }, signOutFailed: true } })} /></AppRouterContext>);
    expect(screen.getByRole("alert").textContent).toBe(copy.signOutFailed);
  });

  it("no failure notice renders while the sign-out state is clean", () => {
    render(<AppRouterContext><SettingsDialog {...makeProps({ account: { view: { kind: "signed_in", label: "p@e.com" } } })} /></AppRouterContext>);
    expect(screen.queryByText(copy.signOutFailed)).toBeNull();
  });
});

describe("SettingsDialog legal links", () => {
  it("closes the dialog with real /terms and /privacy links for mobile visitors", () => {
    render(<AppRouterContext><SettingsDialog {...makeProps()} /></AppRouterContext>);
    const nav = screen.getByRole("navigation", { name: copy.legalNavLabel });
    const links = [...nav.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]);
    expect(links).toEqual([[copy.termsLabel, "/terms"], [copy.privacyLabel, "/privacy"]]);
  });
});

describe("SettingsDialog byok disclosure summary", () => {
  it("a validated key summarizes as saved-valid in the disclosure row", () => {
    const props = patchByok(makeProps(), { status: { kind: "valid", vision: true }, hasSavedKey: true });
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    expect(screen.getAllByText(copy.keySavedValid).length).toBeGreaterThan(0);
  });

  it("a stored-but-untested key summarizes as untested", () => {
    const props = patchByok(makeProps(), { status: { kind: "stored", vision: null }, hasSavedKey: true });
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    expect(screen.getAllByText(copy.keyStoredUntested).length).toBeGreaterThan(0);
  });
});

describe("SettingsDialog clear-control visibility", () => {
  it("a validation failure with no persisted key keeps Clear invisible and untabbable", () => {
    const props = patchByok(makeProps(), { status: { kind: "failed", failure: "key_required" }, hasSavedKey: false });
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    const clear = screen.getByRole("button", { name: copy.clearKeyLabel, hidden: true });
    expect(clear.className).toContain("invisible");
    expect(clear.tabIndex).toBe(-1);
  });

  it("a persisted key reveals Clear even while a later validation failure shows", () => {
    const props = patchByok(makeProps(), { status: { kind: "failed", failure: "key_invalid" }, hasSavedKey: true });
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    const clear = screen.getByRole("button", { name: copy.clearKeyLabel });
    expect(clear.className).not.toContain("invisible");
    expect(clear.tabIndex).not.toBe(-1);
  });
});
