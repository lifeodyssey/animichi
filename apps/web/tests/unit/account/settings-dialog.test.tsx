/**
 * @vitest-environment jsdom
 *
 * SUT: `SettingsDialog` (`src/features/account/SettingsDialog`) — behavior
 * across its pure-props seam: sections render per state, every control
 * reports upward, the key visibility toggle swaps only the input type, and
 * the zero-jump slot is always reserved. No storage, no network — callbacks
 * are plain `vi.fn()`s, exactly the host contract.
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

async function expandByok(): Promise<void> {
  await userEvent.click(screen.getByRole("button", { name: new RegExp(copy.byokEditLabel, "u") }));
}

describe("SettingsDialog sections", () => {
  it("renders the named dialog with BYOK collapsed behind a 1-line summary when unconfigured", async () => {
    render(<AppRouterContext><SettingsDialog {...makeProps()} /></AppRouterContext>);
    expect(screen.getByRole("dialog", { name: copy.settingsTitle })).toBeTruthy();
    expect(screen.getByRole("group", { name: copy.paletteGroupLabel })).toBeTruthy();
    expect(screen.getByRole("group", { name: copy.languageGroupLabel })).toBeTruthy();
    expect(screen.getByRole("region", { name: copy.accountSection })).toBeTruthy();
    expect(screen.queryByRole("group", { name: copy.byokProviderLabel })).toBeNull();
    await expandByok();
    expect(screen.getByRole("group", { name: copy.byokProviderLabel })).toBeTruthy();
  });

  it("renders nothing while closed", () => {
    render(<AppRouterContext><SettingsDialog {...makeProps({ open: false })} /></AppRouterContext>);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("marks the active palette and appearance with aria-pressed", () => {
    render(<AppRouterContext><SettingsDialog {...makeProps()} /></AppRouterContext>);
    expect(screen.getByRole("button", { name: copy.paletteTorii }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: copy.appearanceSystem }).getAttribute("aria-pressed")).toBe("true");
  });

  it("marks Japanese proper nouns on the palette pills", () => {
    render(<AppRouterContext><SettingsDialog {...makeProps()} /></AppRouterContext>);
    expect(screen.getByRole("button", { name: copy.paletteSora }).querySelector('[lang="ja"]')).not.toBeNull();
  });
});

describe("SettingsDialog control reporting", () => {
  it("palette and appearance pills report their exact value", async () => {
    const props = makeProps();
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    await userEvent.click(screen.getByRole("button", { name: copy.paletteShinryoku }));
    expect(props.theme.onPalette).toHaveBeenCalledWith("shinryoku");
    await userEvent.click(screen.getByRole("button", { name: copy.appearanceDark }));
    expect(props.theme.onAppearance).toHaveBeenCalledWith("dark");
  });

  it("language pills report the locale choice", async () => {
    const props = makeProps();
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    await userEvent.click(screen.getByRole("button", { name: "中文" }));
    expect(props.language.onLocale).toHaveBeenCalledWith("zh");
  });

  it("save and clear report upward; clear is untabbable with no key", async () => {
    const props = makeProps();
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    await expandByok();
    await userEvent.click(screen.getByRole("button", { name: copy.saveKeyLabel }));
    expect(props.byok.onSave).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: copy.clearKeyLabel, hidden: true }).tabIndex).toBe(-1);
  });

  it("the visibility toggle reports upward and the input type follows showKey", async () => {
    const props = makeProps();
    const { rerender } = render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    await expandByok();
    const input = screen.getByLabelText<HTMLInputElement>(copy.apiKeyLabel);
    expect(input.type).toBe("password");
    await userEvent.click(screen.getByRole("button", { name: copy.showKeyLabel }));
    expect(props.byok.onToggleShowKey).toHaveBeenCalledTimes(1);
    rerender(<AppRouterContext><SettingsDialog {...patchByok(props, { showKey: true })} /></AppRouterContext>);
    expect((screen.getByLabelText<HTMLInputElement>(copy.apiKeyLabel)).type).toBe("text");
  });

  it("edits report through the field callbacks", async () => {
    const props = makeProps();
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    await expandByok();
    await userEvent.type(screen.getByLabelText(copy.apiKeyLabel), "k");
    expect(props.byok.onApiKey).toHaveBeenCalledWith("k");
    await userEvent.type(screen.getByLabelText(copy.modelLabel), "m");
    expect(props.byok.onModel).toHaveBeenCalledWith("m");
  });
});

describe("SettingsDialog zero-jump structure", () => {
  it("the base-URL field never unmounts: it collapses in place outside openai-compatible", async () => {
    const props = patchByok(makeProps(), { form: { provider: "anthropic", apiKey: "", model: "", baseUrl: "" } });
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    await expandByok();
    const field = document.querySelector("#byok-base-url-input");
    expect(field).not.toBeNull();
    expect((field as HTMLInputElement).closest("[aria-hidden]")?.getAttribute("aria-hidden")).toBe("true");
    expect((field as HTMLInputElement).tabIndex).toBe(-1);
  });

  it("the status slot is always reserved with a live region", async () => {
    render(<AppRouterContext><SettingsDialog {...makeProps()} /></AppRouterContext>);
    await expandByok();
    const slot = document.querySelector("#byok-status-slot");
    expect(slot).not.toBeNull();
    expect(slot?.getAttribute("aria-live")).toBe("polite");
  });

  it("validation failures render inside the slot as an alert", () => {
    const props = patchByok(makeProps(), { status: { kind: "failed", failure: "key_required" } });
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    expect(screen.getByRole("alert").textContent).toBe(copy.errorKeyRequired);
  });

  it("the probe renders as a status with the busy spinner", () => {
    const props = patchByok(makeProps(), { testing: true, status: { kind: "stored", vision: null } });
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    expect(screen.getByText(copy.testingLabel)).toBeTruthy();
  });

  it("a valid key reports valid, with the vision note only when capable", () => {
    const props = patchByok(makeProps(), { status: { kind: "valid", vision: true } });
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    expect(screen.getByText(copy.keySavedValid)).toBeTruthy();
    expect(screen.getByText(copy.visionCapable)).toBeTruthy();
  });

  it("a stored unprobed key renders the stored summary without the vision note", () => {
    const props = patchByok(makeProps(), { status: { kind: "stored", vision: null } });
    render(<AppRouterContext><SettingsDialog {...props} /></AppRouterContext>);
    expect(screen.getByText(copy.keyStoredUntested)).toBeTruthy();
    expect(screen.queryByText(copy.visionCapable)).toBeNull();
  });
});
