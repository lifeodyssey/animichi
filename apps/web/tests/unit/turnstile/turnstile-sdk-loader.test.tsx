/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkbenchChallenge } from "../../../src/components/workbench/WorkbenchChallenge";
import { TURNSTILE_SCRIPT_SRC } from "../../../src/features/chat/components/turnstile-sdk";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../../src/lib/runtime-config/runtime-config";
import { clearTurnstileToken } from "../../../src/lib/turnstile/token-store";
import { installTurnstileSdk } from "../turnstile/turnstile-sdk-fixture";

const SITE_KEY = "0x4AAAAAAAsitekey24chars";
const SIGNED_OUT = { status: "signed_out" } as const;

vi.mock("../../../src/lib/turnstile/pass-exchange", () => ({
  exchangeTurnstilePass: vi.fn(() => Promise.resolve()),
  forgetTurnstilePass: vi.fn(),
  awaitPassExchange: vi.fn(() => Promise.resolve(false)),
  probeTurnstilePass: vi.fn(() => false),
  turnstilePassEstablished: vi.fn(() => false),
}));

function script(): HTMLScriptElement {
  const node = document.head.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT_SRC}"]`);
  if (!node) throw new Error("The official script was not requested");
  return node;
}

beforeEach(() => {
  clearTurnstileToken();
  vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: SITE_KEY });
});

afterEach(() => {
  cleanup(); window.turnstile = undefined;
  document.head.querySelectorAll(`script[src="${TURNSTILE_SCRIPT_SRC}"]`).forEach(node => { node.remove(); });
  vi.unstubAllGlobals();
});

it("loads the official api.js exactly once, async and deferred", () => {
  render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
  render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
  const scripts = document.head.querySelectorAll(`script[src="${TURNSTILE_SCRIPT_SRC}"]`);
  expect(scripts).toHaveLength(1);
  expect(script().async).toBe(true);
  expect(script().defer).toBe(true);
});

it("does not mount a widget if the component leaves before the SDK loads", async () => {
  const view = render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
  view.unmount();
  const sdk = installTurnstileSdk();
  await act(async () => { script().dispatchEvent(new Event("load")); await Promise.resolve(); });
  expect(sdk.render).not.toHaveBeenCalled();
});
