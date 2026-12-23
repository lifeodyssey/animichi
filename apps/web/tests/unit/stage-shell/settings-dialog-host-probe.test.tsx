/**
 * @vitest-environment jsdom
 *
 * SUT: `SettingsDialogHost` (`src/components/stage-shell/SettingsDialogHost`)
 * probe-failure wiring — the save flow reaches the real `byok-probe` fetch
 * boundary (stubbed at `fetch`, never at the module) and the dialog renders
 * the collapsed outcomes: a 400 carries no invalid-input highlight, and an
 * unreachable provider reads as the unreachable failure.
 */
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyRecord } from "../../../src/features/account/copy";
import { SettingsDialogHost } from "../../../src/components/stage-shell/SettingsDialogHost";
import { renderWithLocale, setLanguages } from "../_i18n";

const copy = copyRecord("ja");

vi.mock("../../../src/features/auth/ui/LoginModal", () => ({
  LoginModal: () => null,
}));

/* The probe suites exercise the BYOK write side end to end, which is
 * signed-in-only since Devin r4 thread 1 — the host must be authenticated. */
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => "authenticated" }));

function stubProbeResponse(status: number, body: unknown): void {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) } as unknown as Response)));
}

beforeEach(() => { setLanguages(["ja-JP"]); });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

async function saveAsciiKey(): Promise<void> {
  await userEvent.click(screen.getByRole("button", { name: new RegExp(copy.byokEditLabel, "u") }));
  await userEvent.type(screen.getByLabelText(copy.apiKeyLabel), "sk-live-key-1");
  await userEvent.type(screen.getByLabelText(copy.modelLabel), "gpt-test-1");
  await userEvent.click(screen.getByRole("button", { name: copy.saveKeyLabel }));
}

function keyInput(): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>(copy.apiKeyLabel);
}

describe("SettingsDialogHost probe failure wiring", () => {
  it("a definitive successful probe renders the valid summary with the vision line", async () => {
    stubProbeResponse(200, { vision: true, reachable: true, error_code: null });
    renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} />);
    await screen.findByRole("dialog");
    await saveAsciiKey();
    expect(await screen.findByText(copy.keySavedValid)).toBeTruthy();
    expect(screen.getByText(copy.visionCapable)).toBeTruthy();
  });

  it("an egress-blocked probe renders the unreachable failure without the invalid-input highlight", async () => {
    stubProbeResponse(400, { error: { code: "egress_blocked" } });
    renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} />);
    await screen.findByRole("dialog");
    await saveAsciiKey();
    expect(await screen.findByText(copy.errorUnreachable)).toBeTruthy();
    expect(keyInput().className).not.toContain("border-negative");
  });

  it("an invalid-request probe renders the unreachable failure without the invalid-input highlight", async () => {
    stubProbeResponse(400, { error: { code: "invalid_request" } });
    renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} />);
    await screen.findByRole("dialog");
    await saveAsciiKey();
    expect(await screen.findByText(copy.errorUnreachable)).toBeTruthy();
    expect(keyInput().className).not.toContain("border-negative");
  });

  it("a network failure renders the probe failure without the invalid-input highlight", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("fetch failed"))));
    renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} />);
    await screen.findByRole("dialog");
    await saveAsciiKey();
    expect(await screen.findByText(copy.errorProbeFailed)).toBeTruthy();
    expect(keyInput().className).not.toContain("border-negative");
  });
});
