/** @vitest-environment jsdom */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkbenchChallenge } from "../../../src/components/workbench/WorkbenchChallenge";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../../src/lib/runtime-config/runtime-config";
import { clearTurnstileToken } from "../../../src/lib/turnstile/token-store";
import { installTurnstileSdk, renderedOptions } from "../turnstile/turnstile-sdk-fixture";

const SITE_KEY = "0x4AAAAAAAsitekey24chars";
const SIGNED_OUT = { status: "signed_out" } as const;

vi.mock("../../../src/lib/turnstile/pass-exchange", () => ({
  exchangeTurnstilePass: vi.fn(() => Promise.resolve()),
  forgetTurnstilePass: vi.fn(),
  awaitPassExchange: vi.fn(() => Promise.resolve(false)),
  probeTurnstilePass: vi.fn(() => false),
  turnstilePassEstablished: vi.fn(() => false),
}));

beforeEach(() => {
  clearTurnstileToken();
  vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: SITE_KEY });
});

afterEach(() => { cleanup(); window.turnstile = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([
  ["error-callback", "onAnimichiTurnstileError"],
  ["expired-callback", "onAnimichiTurnstileExpired"],
] as const)("does not deliver a removed widget's %s to a remounted challenge", async (event, handlerName) => {
  const sdk = installTurnstileSdk();
  const first = render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
  await waitFor(() => { expect(sdk.render).toHaveBeenCalledTimes(1); });
  const previous = renderedOptions(sdk);
  first.unmount();
  render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
  await waitFor(() => { expect(sdk.render).toHaveBeenCalledTimes(2); });
  const currentHandler = vi.spyOn(window, handlerName);
  act(() => { previous[event](); });
  expect(currentHandler).not.toHaveBeenCalled();
  act(() => { renderedOptions(sdk, 1)[event](); });
  expect(currentHandler).toHaveBeenCalledOnce();
});
