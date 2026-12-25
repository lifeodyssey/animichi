/** @vitest-environment jsdom */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkbenchChallenge } from "../../../src/components/workbench/WorkbenchChallenge";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../../src/lib/runtime-config/runtime-config";
import { clearTurnstileToken, currentTurnstileToken } from "../../../src/lib/turnstile/token-store";
import { controlWidgetWidth, installTurnstileSdk, renderedOptions } from "./turnstile-sdk-fixture";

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

describe("the real embed respects Cloudflare's minimum widths", () => {
  it("uses flexible at 300px and remounts as compact below 300px", async () => {
    const resize = controlWidgetWidth(300), sdk = installTurnstileSdk();
    render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(sdk.render).toHaveBeenCalledTimes(1); });
    expect(renderedOptions(sdk)).toMatchObject({ size: "flexible", appearance: "interaction-only", theme: "light" });
    act(() => { resize(299); });
    expect(sdk.remove).toHaveBeenCalledWith("1");
    expect(renderedOptions(sdk, 1).size).toBe("compact");
    act(() => { resize(240); });
    expect(sdk.render).toHaveBeenCalledTimes(2);
    act(() => { resize(320); });
    expect(renderedOptions(sdk, 2).size).toBe("flexible");
  });

  it("mounts compact immediately in a narrow container", async () => {
    controlWidgetWidth(240);
    const sdk = installTurnstileSdk();
    render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(sdk.render).toHaveBeenCalledTimes(1); });
    expect(renderedOptions(sdk).size).toBe("compact");
  });

  it("ignores late callbacks from the widget removed during resizing", async () => {
    const resize = controlWidgetWidth(320), sdk = installTurnstileSdk();
    render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(sdk.render).toHaveBeenCalledTimes(1); });
    const oldOptions = renderedOptions(sdk);
    act(() => { resize(250); oldOptions.callback("outdated-test-token"); });
    expect(currentTurnstileToken()).toBeUndefined();
    act(() => { renderedOptions(sdk, 1).callback("current-test-token"); });
    expect(currentTurnstileToken()).toBe("current-test-token");
  });
});

describe("explicit widget lifecycle", () => {
  it("removes the widget on unmount and never delivers its callback afterwards", async () => {
    const sdk = installTurnstileSdk();
    const view = render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(sdk.render).toHaveBeenCalledTimes(1); });
    view.unmount();
    expect(sdk.remove).toHaveBeenCalledWith("1");
    renderedOptions(sdk).callback("removed-test-token");
    expect(currentTurnstileToken()).toBeUndefined();
  });
});
