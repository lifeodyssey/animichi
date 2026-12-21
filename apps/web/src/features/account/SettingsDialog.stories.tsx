/**
 * `SettingsDialog` stories — the in-place settings surface, 0-mock: every
 * callback is a plain state function inside the story harness, exactly the
 * contract the app wires. The interaction proofs carry the FE-T3C
 * measurements: the theme switch swaps ONLY token classes (bounding boxes
 * shift by exactly 0px), and the BYOK visibility toggle never moves the
 * controls below it (0px vertical jump).
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { useState } from "react";
import type { ThemeAppearance, ThemePalette } from "../config/lib/theme-storage";
import type { Locale } from "../../i18n/locales";
import { copyRecord } from "./copy";
import { SettingsDialog } from "./SettingsDialog";
import type { SettingsDialogProps } from "./SettingsDialog";
import type { ByokCredentialStatus } from "./lib/byok-view";
import type { ByokFormValues } from "./ByokSection";
import { modelAfterProviderSwitch } from "./lib/byok-view";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import type { StoryLocale } from "../../../.storybook/storybook-copy";
import type { AccountView } from "./AccountSection";

const meta = {
  title: "Washi/Account/SettingsDialog",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

interface HarnessState {
  readonly form: ByokFormValues;
  readonly status: ByokCredentialStatus;
  readonly testing: boolean;
  readonly showKey: boolean;
  readonly keyError: boolean;
  readonly palette: ThemePalette;
  readonly appearance: ThemeAppearance;
  readonly locale: Locale;
  readonly account: AccountView;
}

const INITIAL_FORM: ByokFormValues = { provider: "openai-compatible", apiKey: "", model: "", baseUrl: "" };

const BASE_STATE = { status: { kind: "none" } as ByokCredentialStatus, testing: false, showKey: false, keyError: false, palette: "torii" as ThemePalette, appearance: "system" as ThemeAppearance, locale: "ja" as Locale, account: { kind: "guest" } as AccountView };

function initialState(overrides: Partial<HarnessState>): HarnessState {
  return { form: INITIAL_FORM, ...BASE_STATE, ...overrides };
}

/* The theme pills mirror the toolbar matrix the screenshot matrix drives:
 * a `palette:shinryoku` global must render with `新緑` selected, not the
 * torii default the harness would otherwise boot with. Appearance follows
 * the same global except `system`, which no toolbar item selects. */
function storyThemeSeed(globals: unknown): Pick<HarnessState, "palette" | "appearance"> {
  const fields = typeof globals === "object" && globals !== null ? globals as Record<string, unknown> : {};
  const palette = fields.palette === "sora" || fields.palette === "shinryoku" ? fields.palette : "torii";
  const appearance = fields.appearance === "dark" ? "dark" : "light";
  return { palette, appearance };
}

function useDialogProps(overrides: Partial<HarnessState>, l: StoryLocale, globals: unknown): SettingsDialogProps {
  const [open, setOpen] = useState(true);
  const [state, setState] = useState<HarnessState>(() => initialState({ ...storyThemeSeed(globals), ...overrides }));
  const language = { locale: state.locale, onLocale: (locale: Locale) => { setState((prev) => ({ ...prev, locale })); } };
  const core = { open, onOpenChange: setOpen, copy: copyRecord(l), language, account: { view: state.account, onSignIn: () => undefined, onSignOut: () => undefined } };
  return { ...core, byok: byokHandlers(state, setState), theme: themeHandlers(state, setState) };
}

type SetState = (update: (prev: HarnessState) => HarnessState) => void;

function patchForm(setState: SetState, patch: Partial<ByokFormValues>): void {
  setState((prev) => ({ ...prev, form: { ...prev.form, ...patch }, keyError: false }));
}

function fieldHandlers(setState: SetState) {
  return {
    onProvider: (provider: ByokFormValues["provider"]) => { setState((prev) => ({ ...prev, form: { ...prev.form, provider, model: modelAfterProviderSwitch(provider, prev.form.model) } })); },
    onApiKey: (apiKey: string) => { patchForm(setState, { apiKey }); },
    onModel: (model: string) => { patchForm(setState, { model }); },
    onBaseUrl: (baseUrl: string) => { patchForm(setState, { baseUrl }); },
  };
}

function actionHandlers(setState: SetState) {
  return {
    onToggleShowKey: () => { setState((prev) => ({ ...prev, showKey: !prev.showKey })); },
    onSave: () => { setState((prev) => saveResultOf(prev)); },
    onClear: () => { setState((prev) => ({ ...prev, status: { kind: "none" }, form: INITIAL_FORM, keyError: false })); },
  };
}

function byokHandlers(state: HarnessState, setState: SetState): SettingsDialogProps["byok"] {
  const snapshot = { form: state.form, status: state.status, testing: state.testing, showKey: state.showKey, keyErrorKey: state.keyError ? "errorKeyRequired" as const : null };
  return { ...snapshot, ...fieldHandlers(setState), ...actionHandlers(setState) };
}

function saveResultOf(prev: HarnessState): HarnessState {
  if (prev.form.apiKey.trim() === "") return { ...prev, keyError: true, status: { kind: "failed", failure: "key_required" } };
  return { ...prev, keyError: false, status: { kind: "stored", vision: null }, form: { ...prev.form, apiKey: "" } };
}

function themeHandlers(state: HarnessState, setState: SetState): SettingsDialogProps["theme"] {
  return {
    palette: state.palette,
    appearance: state.appearance,
    onPalette: (palette) => { setState((prev) => ({ ...prev, palette })); },
    onAppearance: (appearance) => { setState((prev) => ({ ...prev, appearance })); },
  };
}

function Harness({ overrides, l, globals }: Readonly<{ overrides: Partial<HarnessState>; l: StoryLocale; globals: unknown }>) {
  return <SettingsDialog {...useDialogProps(overrides, l, globals)} />;
}

function renderDialog(overrides: Partial<HarnessState>) {
  return (_args: unknown, context: { globals: unknown }) => <Harness overrides={overrides} l={storyLocaleOf(context.globals)} globals={context.globals} />;
}

function dialogBody(canvasElement: HTMLElement) {
  return within(canvasElement.ownerDocument.body);
}

function rectOf(element: Element): { x: number; y: number; width: number; height: number } {
  const rect = element.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

export const Guest: Story = {
  render: renderDialog({}),
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const copy = copyRecord(l);
    const root = dialogBody(canvasElement);
    await expect(await root.findByRole("dialog", { name: copy.settingsTitle })).toBeVisible();
    await expect(root.getByRole("group", { name: copy.paletteGroupLabel })).toBeVisible();
    await expect(root.getByRole("button", { name: copy.signInLabel })).toBeVisible();
  },
};

export const SignedIn: Story = {
  render: renderDialog({ account: { kind: "signed_in", label: "kitsune@example.jp" } }),
  play: async ({ canvasElement, globals }) => {
    const root = dialogBody(canvasElement);
    const copy = copyRecord(storyLocaleOf(globals));
    await expect(await root.findByText("kitsune@example.jp")).toBeVisible();
    await expect(root.getByRole("button", { name: copy.signOutLabel })).toBeVisible();
  },
};

export const KeySavedValid: Story = {
  render: renderDialog({ status: { kind: "valid", vision: true } }),
  play: async ({ canvasElement, globals }) => {
    const root = dialogBody(canvasElement);
    await expect(await root.findByText(copyRecord(storyLocaleOf(globals)).keySavedValid)).toBeVisible();
  },
};

export const ValidationError: Story = {
  render: renderDialog({ status: { kind: "failed", failure: "key_required" }, keyError: true }),
  play: async ({ canvasElement }) => {
    const root = dialogBody(canvasElement);
    await expect((await root.findAllByRole("alert")).length).toBeGreaterThan(0);
  },
};

export const Testing: Story = {
  render: renderDialog({ testing: true, status: { kind: "stored", vision: null } }),
  play: async ({ canvasElement, globals }) => {
    const root = dialogBody(canvasElement);
    await expect(await root.findByText(copyRecord(storyLocaleOf(globals)).testingLabel)).toBeVisible();
  },
};

/** THE zero-layout-shift proof (FE-T3C AC): switching palette or appearance
 * swaps ONLY the token-derived classes — the bounding boxes of the dialog,
 * its pills and every section measure identical before and after. */
export const ThemeSwitchZeroShift: Story = {
  name: "Theme switch · 0px layout shift",
  render: renderDialog({}),
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    const root = dialogBody(canvasElement);
    const dialog = await root.findByRole("dialog", { name: copy.settingsTitle });
    const before = measureBoxes(dialog, copy, root);
    await userEvent.click(root.getByRole("button", { name: copy.paletteSora }));
    await userEvent.click(root.getByRole("button", { name: copy.appearanceDark }));
    await expect(measureBoxes(dialog, copy, root)).toEqual(before);
  },
};

function measureBoxes(dialog: HTMLElement, copy: ReturnType<typeof copyRecord>, root: ReturnType<typeof dialogBody>): unknown {
  const save = root.getByRole("button", { name: copy.saveKeyLabel });
  const paletteRow = root.getByRole("group", { name: copy.paletteGroupLabel });
  return { dialog: rectOf(dialog), save: rectOf(save), paletteRow: rectOf(paletteRow) };
}

/** THE BYOK zero-jump proof: toggling key visibility swaps only the input's
 * `type` — the status slot and the action row never move vertically. */
export const ByokToggleZeroJump: Story = {
  name: "BYOK visibility toggle · 0px jump",
  render: renderDialog({ status: { kind: "stored", vision: null } }),
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    const root = dialogBody(canvasElement);
    const save = await root.findByRole("button", { name: copy.saveKeyLabel });
    const beforeY = save.getBoundingClientRect().y;
    await userEvent.click(root.getByRole("button", { name: copy.showKeyLabel }));
    await expect(save.getBoundingClientRect().y).toBe(beforeY);
    await userEvent.click(root.getByRole("button", { name: copy.hideKeyLabel }));
    await expect(save.getBoundingClientRect().y).toBe(beforeY);
  },
};

/** Provider switching never moves the slot either — the base-URL field
 * collapses in place. */
export const ProviderSwitchZeroJump: Story = {
  name: "Provider switch · 0px jump",
  render: renderDialog({}),
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    const root = dialogBody(canvasElement);
    const save = await root.findByRole("button", { name: copy.saveKeyLabel });
    const beforeY = save.getBoundingClientRect().y;
    await userEvent.click(root.getByRole("button", { name: copy.providerAnthropic }));
    await expect(save.getBoundingClientRect().y).toBe(beforeY);
    await userEvent.click(root.getByRole("button", { name: copy.providerGemini }));
    await expect(save.getBoundingClientRect().y).toBe(beforeY);
  },
};

export const SaveFlowFillsStatus: Story = {
  name: "Save flow · validation then stored",
  render: renderDialog({}),
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    const root = dialogBody(canvasElement);
    await userEvent.click(await root.findByRole("button", { name: copy.saveKeyLabel }));
    await expect(root.getByRole("alert")).toBeVisible();
    const input = root.getByLabelText(copy.apiKeyLabel);
    await userEvent.type(input, "sk-test-key-1234");
    await userEvent.click(root.getByRole("button", { name: copy.saveKeyLabel }));
    await expect(await root.findByText(copy.keyStoredUntested)).toBeVisible();
  },
};
