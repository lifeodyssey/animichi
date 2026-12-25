/**
 * @vitest-environment jsdom
 *
 * SUT: `WorkbenchChallenge` — the inline anonymous challenge seam. Its
 * contracts decide who pays for a challenge at all: the settled-auth rule
 * (pending never arms, signed-in never arms, only a settled signed-out
 * verdict mounts the widget) is what keeps a signed-in visitor with a cold
 * auth cache from ever paying for the challenge script, and the widget's
 * own callbacks are the token store's write path (solve remembers, error
 * or expiry clears) so the first anonymous turn can actually send.
 */

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetTurnstilePass } from "../../../src/lib/turnstile/pass-exchange";
import { clearTurnstileToken, currentTurnstileToken, rememberTurnstileToken } from "../../../src/lib/turnstile/token-store";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../../src/lib/runtime-config/runtime-config";
import { WorkbenchChallenge } from "../../../src/components/workbench/WorkbenchChallenge";
import { installTurnstileSdk } from "../turnstile/turnstile-sdk-fixture";

const SITE_KEY = "0x4AAAAAAAsitekey24chars";
const SIGNED_OUT = { status: "signed_out" } as const;
const SIGNED_IN = { status: "signed_in", accountId: "u-1" } as const;
const PENDING = { status: "pending" } as const;

beforeEach(() => {
  clearTurnstileToken();
  vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: SITE_KEY });
});

afterEach(() => {
  forgetTurnstilePass();
  cleanup();
  window.turnstile = undefined;
  window.onAnimichiTurnstile = undefined;
  window.onAnimichiTurnstileError = undefined;
  window.onAnimichiTurnstileExpired = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function flushOnce(): Promise<void> {
  await act(async () => { await Promise.resolve(); });
}

describe("the settled-auth rule decides what mounts", () => {
  it("mounts the interaction-only widget once auth settles signed-out", async () => {
    const sdk = installTurnstileSdk();
    render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(sdk.render).toHaveBeenCalledTimes(1); });
    expect(window.onAnimichiTurnstile).toBeTypeOf("function");
  });

  it("mounts nothing while auth is pending, even when the verdict arrives signed-out later", async () => {
    const sdk = installTurnstileSdk();
    const view = render(<WorkbenchChallenge authStatus={PENDING} />);
    await flushOnce();
    expect(sdk.render).not.toHaveBeenCalled();
    expect(window.onAnimichiTurnstile).toBeUndefined();
    view.rerender(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(sdk.render).toHaveBeenCalledTimes(1); });
  });

  it("mounts nothing when pending settles signed-in — the cold-cache race the seam exists for", async () => {
    /* The probe's first paint is `pending`; a synchronous cache check used
     * to read signed-out there and arm the widget for a signed-in visitor
     * whose probe simply had not landed. Settled-only mounting means ZERO
     * renders and ZERO callback bindings on the whole pending→signed-in path. */
    const sdk = installTurnstileSdk();
    const view = render(<WorkbenchChallenge authStatus={PENDING} />);
    await flushOnce();
    view.rerender(<WorkbenchChallenge authStatus={SIGNED_IN} />);
    await flushOnce();
    expect(sdk.render).not.toHaveBeenCalled();
    expect(window.onAnimichiTurnstile).toBeUndefined();
  });

  it("unmounts the widget when a signed-out verdict flips to signed-in", async () => {
    const sdk = installTurnstileSdk();
    const view = render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(sdk.render).toHaveBeenCalledTimes(1); });
    view.rerender(<WorkbenchChallenge authStatus={SIGNED_IN} />);
    await flushOnce();
    expect(sdk.remove).toHaveBeenCalledWith("1");
    expect(window.onAnimichiTurnstile).toBeUndefined();
  });

  it("mounts nothing when the build has no site key", async () => {
    vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: undefined });
    const sdk = installTurnstileSdk();
    render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await flushOnce();
    expect(sdk.render).not.toHaveBeenCalled();
  });

  it("mounts nothing while a valid token is already held", async () => {
    rememberTurnstileToken("held-token");
    const sdk = installTurnstileSdk();
    render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await flushOnce();
    expect(sdk.render).not.toHaveBeenCalled();
  });
});

describe("the challenge callbacks are the token store's write path", () => {
  it("a solve writes the token store the chat headers read, and unmounting unbinds the callback", async () => {
    installTurnstileSdk();
    const view = render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(window.onAnimichiTurnstile).toBeTypeOf("function"); });
    act(() => { window.onAnimichiTurnstile?.("solved-token"); });
    expect(currentTurnstileToken()).toBe("solved-token");
    view.unmount();
    /* A detached widget must never write into the store again: the binding
     * dies with the mount, so a late vendor callback hits nothing. */
    expect(window.onAnimichiTurnstile).toBeUndefined();
  });

  it("a solve ALSO posts the verify exchange — the spent token leaves the store", async () => {
    /* The pass exchange at the seam: a solved widget spends its token at
     * `/v1/turnstile/verify` and the pass's establishment drops it. The
     * exchange is async fire-and-forget from the callback, so the assert
     * waits for the network mock rather than a clock. */
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))));
    installTurnstileSdk();
    render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(window.onAnimichiTurnstile).toBeTypeOf("function"); });
    act(() => { window.onAnimichiTurnstile?.("solved-token"); });
    await waitFor(() => { expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1); });
    await waitFor(() => { expect(currentTurnstileToken()).toBeUndefined(); });
  });

  it("an error callback clears the token a solve just remembered", async () => {
    installTurnstileSdk();
    render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(window.onAnimichiTurnstile).toBeTypeOf("function"); });
    act(() => { window.onAnimichiTurnstile?.("solved-token"); });
    act(() => { window.onAnimichiTurnstileError?.(); });
    expect(currentTurnstileToken()).toBeUndefined();
  });

  it("an expiry callback clears the token a solve just remembered", async () => {
    installTurnstileSdk();
    render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await waitFor(() => { expect(window.onAnimichiTurnstile).toBeTypeOf("function"); });
    act(() => { window.onAnimichiTurnstile?.("solved-token"); });
    act(() => { window.onAnimichiTurnstileExpired?.(); });
    expect(currentTurnstileToken()).toBeUndefined();
  });
});

describe("the widget reflects the page's own theme and language", () => {
  it("the night theme passes the dark face, and a zh document language passes zh-cn", async () => {
    installTurnstileSdk();
    document.documentElement.dataset.theme = "night";
    document.documentElement.lang = "zh";
    render(<WorkbenchChallenge authStatus={SIGNED_OUT} />);
    await flushOnce();
    const widget = document.querySelector("[data-theme='dark']");
    expect(widget).not.toBeNull();
    expect(document.querySelector("[data-language='zh-cn']")).not.toBeNull();
    delete document.documentElement.dataset.theme;
    document.documentElement.lang = "ja";
  });
});
