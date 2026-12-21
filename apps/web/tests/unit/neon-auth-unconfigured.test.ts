/**
 * @vitest-environment jsdom
 *
 * SUT: the unconfigured-browser binding of `neon-auth`. Differential by
 * construction: this file never statically imports `neon-auth-client`, and
 * its mock factory records whether the client module was even LOADED — so
 * the assertions die the moment the short-circuit in `authSessionSource`
 * disappears and the browser pays for the 75 KB SDK it can never use.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { clientModuleLoaded } = vi.hoisted(() => ({ clientModuleLoaded: vi.fn() }));

vi.mock("../../src/lib/auth/neon-auth-client", () => {
  clientModuleLoaded();
  return {
    sendMagicLink: vi.fn(),
    redeemAuthToken: vi.fn(),
    fetchAuthToken: vi.fn(),
    signOut: vi.fn(),
    resetNeonAuthClient: vi.fn(),
  };
});

import {
  fetchAuthToken, isNeonAuthConfigured, redeemAuthToken, resetAuthSessionSource, sendMagicLink, signOutSession,
} from "../../src/lib/auth/neon-auth";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../src/lib/runtime-config/runtime-config";

const request = { email: "fan@example.com", callbackURL: "https://app.test/auth/callback" };

beforeEach(() => {
  vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, DEFAULT_RUNTIME_CONFIG);
});

afterEach(() => {
  resetAuthSessionSource();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("an unconfigured browser never loads the auth client", () => {
  it("answers all four verbs negatively without the client module being imported at all", async () => {
    expect(isNeonAuthConfigured()).toBe(false);
    expect(await fetchAuthToken()).toBeUndefined();
    expect(await sendMagicLink(request)).toBe("not_configured");
    expect(await redeemAuthToken()).toEqual({ error: { message: "" } });
    expect(await signOutSession()).toBe(true);
    /* The whole point of the binding: not one of these verbs needed the SDK
     * — with the short-circuit deleted this count goes nonzero and fails. */
    expect(clientModuleLoaded).not.toHaveBeenCalled();
  });

  it("loads the client exactly once when the deployment turns out to be configured", async () => {
    expect(await fetchAuthToken()).toBeUndefined();
    expect(clientModuleLoaded).not.toHaveBeenCalled();
    vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, neonAuthBaseUrl: "https://auth.test/neondb/auth" });
    await fetchAuthToken();
    expect(clientModuleLoaded).toHaveBeenCalledTimes(1);
  });
});
