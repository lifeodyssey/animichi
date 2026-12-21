/**
 * @vitest-environment jsdom
 *
 * SUT: `useByokSettings` boot & save paths (`src/features/chat/use-byok-settings`)
 * — the panel must boot its form from the stored credential (including the
 * openai-compatible base-url round-trip) and a save with a custom base URL
 * must carry it into storage. Exercised through the `ByokSettings` host so
 * the assertions read like a visit, not like plumbing.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ByokProbeOutcome } from "../../../src/features/chat/byok-probe";
import { ByokSettings } from "../../../src/features/chat/components/ByokSettings";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { saveByokConfig, getByokConfig } from "../../../src/lib/byok/byok-storage";

const dict = chatDictFor("ja");

function renderPanel() {
  const probe = vi.fn().mockResolvedValue({ kind: "ok", vision: true, definitive: true } satisfies ByokProbeOutcome);
  render(<ByokSettings dict={dict} auth="authenticated" baseUrl="http://agent.test" probe={probe} />);
  return probe;
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.clearAllMocks();
});

describe("ByokSettings — boot from a stored credential", () => {
  it("a stored openai-compatible config rehydrates provider, model and base url", () => {
    saveByokConfig({ provider: "openai-compatible", apiKey: "sk-saved-key", model: "my-model", baseUrl: "https://proxy.example/v1" });
    renderPanel();
    expect(screen.getByLabelText<HTMLInputElement>(dict.byok.modelLabel).value).toBe("my-model");
    expect(screen.getByLabelText<HTMLInputElement>(dict.byok.baseUrlLabel).value).toBe("https://proxy.example/v1");
  });

  it("a stored config without a base url boots the blank field", () => {
    saveByokConfig({ provider: "anthropic", apiKey: "sk-saved-key", model: "claude-x" });
    renderPanel();
    expect(screen.queryByLabelText(dict.byok.baseUrlLabel)).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>(dict.byok.modelLabel).value).toBe("claude-x");
  });
});

describe("ByokSettings — the save writes the base url into storage", () => {
  it("an openai-compatible save carries the custom base url", async () => {
    renderPanel();
    fireEvent.change(screen.getByLabelText(dict.byok.apiKeyLabel), { target: { value: "sk-new-key-123" } });
    fireEvent.change(screen.getByLabelText(dict.byok.modelLabel), { target: { value: "new-model" } });
    fireEvent.change(screen.getByLabelText(dict.byok.baseUrlLabel), { target: { value: " https://proxy.example/v1 " } });
    fireEvent.click(screen.getByRole("button", { name: dict.byok.save }));
    await waitFor(() => { expect(getByokConfig()?.apiKey).toBe("sk-new-key-123"); });
    expect(getByokConfig()?.baseUrl).toBe("https://proxy.example/v1");
  });
});
