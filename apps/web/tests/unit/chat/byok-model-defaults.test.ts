/**
 * SUT: `defaultModelFor` / `modelAfterSwitch` (`src/features/chat/use-byok-settings`)
 * — the OQ-1 default-model rules as pure functions. They are exported as the
 * single source of truth (the settings-dialog stories consume the same
 * module), so the rules are pinned here directly instead of through the
 * panel's DOM.
 */
import { describe, expect, it } from "vitest";
import { BYOK_DEFAULT_MODEL } from "../../../src/lib/byok/byok-storage";
import { defaultModelFor, modelAfterSwitch } from "../../../src/features/chat/use-byok-settings";

describe("defaultModelFor — one default per named family, none for openai-compatible", () => {
  it("names the Anthropic and Gemini defaults and leaves openai-compatible blank", () => {
    expect(defaultModelFor("anthropic")).toBe(BYOK_DEFAULT_MODEL.anthropic);
    expect(defaultModelFor("gemini")).toBe(BYOK_DEFAULT_MODEL.gemini);
    expect(defaultModelFor("openai-compatible")).toBe("");
  });
});

describe("modelAfterSwitch — pre-fill unless the user typed their own", () => {
  it("an empty or untouched-default field follows the switch", () => {
    expect(modelAfterSwitch("anthropic", "")).toBe(BYOK_DEFAULT_MODEL.anthropic);
    expect(modelAfterSwitch("gemini", "   ")).toBe(BYOK_DEFAULT_MODEL.gemini);
    expect(modelAfterSwitch("gemini", BYOK_DEFAULT_MODEL.anthropic)).toBe(BYOK_DEFAULT_MODEL.gemini);
  });

  it("a hand-entered model name always survives the switch", () => {
    expect(modelAfterSwitch("anthropic", "my-own-model")).toBe("my-own-model");
    expect(modelAfterSwitch("openai-compatible", "my-own-model")).toBe("my-own-model");
  });
});
