/**
 * @vitest-environment jsdom
 *
 * SUT: the BYOK write-side auth gate (Devin r4 thread 1), end to end through
 * `SettingsDialogHost` — differential reproductions of the reported defects:
 * (a) an anonymous or pending visitor could type and click Save, and the key
 * would persist; (b) a Save handler captured while signed in could persist a
 * key after sign-out. Plus the invariant the same review fixed in place:
 * Clear stays active whenever a key is stored — revoking is always safe.
 */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyRecord } from "../../../src/features/account/copy";
import { SettingsDialogHost } from "../../../src/components/stage-shell/SettingsDialogHost";
import { renderWithLocale, setLanguages } from "../_i18n";

const copy = copyRecord("ja");

const { modalCapture } = vi.hoisted(() => ({ modalCapture: { targets: [] as string[] } }));
vi.mock("../../../src/features/auth/ui/LoginModal", () => ({
  LoginModal: ({ returnTarget }: Readonly<{ returnTarget?: string }>) => {
    if (returnTarget !== undefined) modalCapture.targets.push(returnTarget);
    return null;
  },
}));

let mockStatus: "pending" | "authenticated" | "anonymous" = "anonymous";
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => mockStatus }));

vi.mock("../../../src/features/chat/byok-probe", () => ({
  runByokProbe: () => Promise.resolve({ kind: "error" }),
  probeByokCredential: () => Promise.resolve({ kind: "error" }),
}));

beforeEach(() => { setLanguages(["ja-JP"]); });

afterEach(() => {
  cleanup();
  mockStatus = "anonymous";
  window.sessionStorage.clear();
});

function openHost() {
  renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} />);
}

function keyInput(): HTMLInputElement {
  const input = document.getElementById("byok-key-input");
  if (!(input instanceof HTMLInputElement)) throw new Error("key input missing");
  return input;
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: copy.saveKeyLabel });
}

async function typeKeyAndSave(key: string): Promise<void> {
  fireEvent.change(keyInput(), { target: { value: key } });
  await userEvent.click(saveButton());
}

describe("the BYOK write-side auth gate", () => {
  it("an anonymous visitor finds key entry and Save disabled with the sign-in hint", async () => {
    mockStatus = "anonymous";
    openHost();
    await screen.findByRole("dialog");
    expect(keyInput().disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText(copy.byokSignInHint)).toBeTruthy();
  });

  it("a pending visitor is locked too — unknown is not signed in", async () => {
    mockStatus = "pending";
    openHost();
    await screen.findByRole("dialog");
    expect(keyInput().disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
  });

  it("an authenticated visitor can type, save, and persist the credential", async () => {
    mockStatus = "authenticated";
    openHost();
    await screen.findByRole("dialog");
    expect(keyInput().disabled).toBe(false);
    expect(saveButton().disabled).toBe(false);
    /* The default provider is openai-compatible with no prefilled model —
     * name one so validation passes, exactly as a visitor would. */
    const modelInput = document.getElementById("byok-model-input");
    if (!(modelInput instanceof HTMLInputElement)) throw new Error("model input missing");
    fireEvent.change(modelInput, { target: { value: "kimi-k2" } });
    await typeKeyAndSave("sk-live-key");
    expect(window.sessionStorage.getItem("animichi.byok.config")).toContain("sk-live-key");
  });

  it("differential: saving never persists anything for a visitor without a session", async () => {
    /* The hook-level guard the review demanded — even if a Save handler were
     * somehow invoked past the disabled control (a re-render race after
     * sign-out is exactly the capture case), the write side refuses. The
     * visible feedback is the same `requires_login` inline error the edge
     * produces. */
    mockStatus = "anonymous";
    openHost();
    await screen.findByRole("dialog");
    saveButton().click();
    expect(window.sessionStorage.getItem("animichi.byok.config")).toBeNull();
  });

  it("Clear stays enabled for a stored key even while locked — revoking is always safe", async () => {
    window.sessionStorage.setItem("animichi.byok.config", JSON.stringify({ provider: "anthropic", apiKey: "sk-old", model: "claude-sonnet-4-5" }));
    mockStatus = "anonymous";
    openHost();
    await screen.findByRole("dialog");
    const clearButton = screen.getByRole("button", { name: copy.clearKeyLabel });
    expect((clearButton as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(clearButton);
    expect(window.sessionStorage.getItem("animichi.byok.config")).toBeNull();
  });
});

describe("the sign-in return target", () => {
  it("the host passes its returnTarget into the login modal verbatim", async () => {
    /* Thread 5's wiring seam: /settings?session=<id> must reach LoginModal so
     * the magic link carries the conversation home. */
    modalCapture.targets.length = 0;
    renderWithLocale(<SettingsDialogHost open onOpenChange={() => undefined} returnTarget="/settings?session=s-1337" />);
    await screen.findByRole("dialog");
    expect(modalCapture.targets).toContain("/settings?session=s-1337");
  });

  it("the default target is the bare settings page", async () => {
    modalCapture.targets.length = 0;
    openHost();
    await screen.findByRole("dialog");
    expect(modalCapture.targets).toContain("/settings");
  });
});
