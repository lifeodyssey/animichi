/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatEntryGate } from "../../../src/features/chat/ChatEntryGate";
import { LocaleProvider } from "../../../src/i18n/LocaleProvider";
import { MAIN_CONTENT_ID } from "../../../src/lib/MainContent";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../../src/lib/runtime-config/runtime-config";
import { setLanguages } from "../_i18n";

vi.mock("../../../src/lib/auth/mock-mode-flag", () => ({ MOCK_MODE_ENABLED: true }));
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => "anonymous" as const }));

beforeEach(() => {
  setLanguages(["en-US"]);
  vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: undefined });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ChatEntryGate in dev-mock mode", () => {
  it("renders MockSignedOutEntry inside MainContent when Turnstile site key is absent", () => {
    render(
      <LocaleProvider>
        <ChatEntryGate><p>chat mounted</p></ChatEntryGate>
      </LocaleProvider>,
    );
    const main = screen.getByRole("main");
    expect(main.id).toBe(MAIN_CONTENT_ID);
    expect(main.getAttribute("tabindex")).toBe("-1");
    expect(main.contains(screen.getByRole("heading", { name: "Mock signed-out mode" }))).toBe(true);
    expect(document.querySelector("[data-dev-mock-signin='true']")).toBeTruthy();
  });
});
