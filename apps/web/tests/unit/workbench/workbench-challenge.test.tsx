/**
 * @vitest-environment jsdom
 *
 * SUT: `WorkbenchChallenge` — the inline anonymous challenge seam. Its
 * contracts decide who pays for a challenge at all: nothing mounts when the
 * build has no site key, nothing mounts for a signed-in visitor, nothing
 * mounts while a valid token is already held; and a mounted widget's own
 * callbacks are the token store's write path (solve remembers, error or
 * expiry clears) so the first anonymous turn can actually send.
 */

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearTurnstileToken, currentTurnstileToken, rememberTurnstileToken } from "../../../src/lib/turnstile/token-store";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../../src/lib/runtime-config/runtime-config";
import { WorkbenchChallenge } from "../../../src/components/workbench/WorkbenchChallenge";
import { installTurnstileSdk } from "../chat/turnstile-sdk-fixture";

const SITE_KEY = "0x4AAAAAAAsitekey24chars";

const { signedIn } = vi.hoisted(() => ({ signedIn: { current: false } }));
vi.mock("../../../src/lib/auth/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../src/lib/auth/auth-session")>();
  return { ...original, hasAuthSession: () => signedIn.current };
});

beforeEach(() => {
  signedIn.current = false;
  clearTurnstileToken();
  vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: SITE_KEY });
});

afterEach(() => {
  cleanup();
  window.turnstile = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the inline anonymous challenge seam", () => {
  it("mounts the interaction-only widget for an anonymous visitor", async () => {
    const sdk = installTurnstileSdk();
    render(<WorkbenchChallenge />);
    await waitFor(() => { expect(sdk.render).toHaveBeenCalledTimes(1); });
    expect(window.onAnimichiTurnstile).toBeTypeOf("function");
  });

  it("mounts nothing when the build has no site key", async () => {
    vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: undefined });
    const sdk = installTurnstileSdk();
    render(<WorkbenchChallenge />);
    await act(async () => { await Promise.resolve(); });
    expect(sdk.render).not.toHaveBeenCalled();
  });

  it("mounts nothing for a signed-in visitor", async () => {
    signedIn.current = true;
    const sdk = installTurnstileSdk();
    render(<WorkbenchChallenge />);
    await act(async () => { await Promise.resolve(); });
    expect(sdk.render).not.toHaveBeenCalled();
  });

  it("mounts nothing while a valid token is already held", async () => {
    rememberTurnstileToken("held-token");
    const sdk = installTurnstileSdk();
    render(<WorkbenchChallenge />);
    await act(async () => { await Promise.resolve(); });
    expect(sdk.render).not.toHaveBeenCalled();
  });

});

describe("the challenge callbacks are the token store's write path", () => {
  it("a solve writes the token store the chat headers read", async () => {
    installTurnstileSdk();
    render(<WorkbenchChallenge />);
    await waitFor(() => { expect(window.onAnimichiTurnstile).toBeTypeOf("function"); });
    act(() => { window.onAnimichiTurnstile?.("solved-token"); });
    expect(currentTurnstileToken()).toBe("solved-token");
  });

  it("an error callback clears the token a solve just remembered", async () => {
    installTurnstileSdk();
    render(<WorkbenchChallenge />);
    await waitFor(() => { expect(window.onAnimichiTurnstile).toBeTypeOf("function"); });
    act(() => { window.onAnimichiTurnstile?.("solved-token"); });
    act(() => { window.onAnimichiTurnstileError?.(); });
    expect(currentTurnstileToken()).toBeUndefined();
  });

  it("an expiry callback clears the token a solve just remembered", async () => {
    installTurnstileSdk();
    render(<WorkbenchChallenge />);
    await waitFor(() => { expect(window.onAnimichiTurnstile).toBeTypeOf("function"); });
    act(() => { window.onAnimichiTurnstile?.("solved-token"); });
    act(() => { window.onAnimichiTurnstileExpired?.(); });
    expect(currentTurnstileToken()).toBeUndefined();
  });
});
