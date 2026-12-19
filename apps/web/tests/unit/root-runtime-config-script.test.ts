import { describe, expect, it } from "vitest";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG, type RuntimeConfig } from "../../src/lib/runtime-config/runtime-config";
import { runtimeConfigInlineScript } from "../../src/routes/__root";

const HOSTILE_CONFIG: RuntimeConfig = {
  ...DEFAULT_RUNTIME_CONFIG,
  api: { siteOrigin: "https://api.example/</script><script>alert(1)</script>" },
  turnstileSiteKey: "key&foo=bar>baz<qux",
  cfBeaconToken: "line\u2028sep\u2029end<!--comment-->",
};

describe("runtimeConfigInlineScript escaping", () => {
  it("escapes HTML-significant characters and JS line separators", () => {
    const script = runtimeConfigInlineScript(HOSTILE_CONFIG);
    expect(script).not.toContain("</script");
    expect(script).not.toContain("<");
    expect(script).not.toContain(">");
    expect(script).not.toContain("&");
    expect(script).not.toContain("\u2028");
    expect(script).not.toContain("\u2029");
    expect(script).toContain("\\u003c/script\\u003e");
    expect(script).toContain("\\u0026");
    expect(script).toContain("\\u2028");
    expect(script).toContain("\\u2029");
  });

  it("serializes a valid assignment whose escaped JSON decodes back to the exact config", () => {
    const script = runtimeConfigInlineScript(HOSTILE_CONFIG);
    const prefix = `window[${JSON.stringify(RUNTIME_CONFIG_GLOBAL_KEY)}] ??= `;
    expect(script.startsWith(prefix)).toBe(true);
    expect(script.endsWith(";")).toBe(true);
    const payload = script.slice(prefix.length, -1);
    expect(JSON.parse(payload)).toEqual(HOSTILE_CONFIG);
  });
});
