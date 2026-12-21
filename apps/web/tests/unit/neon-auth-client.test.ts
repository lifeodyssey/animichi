/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createAuthClient, BetterAuthVanillaAdapter, magicLink, getSession, sdkSignOut } = vi.hoisted(() => ({
  createAuthClient: vi.fn(),
  BetterAuthVanillaAdapter: vi.fn(() => vi.fn()),
  magicLink: vi.fn(),
  getSession: vi.fn(),
  sdkSignOut: vi.fn(),
}));

vi.mock("@neondatabase/auth", () => ({ createAuthClient }));
vi.mock("@neondatabase/auth/vanilla", () => ({ BetterAuthVanillaAdapter }));

import {
  fetchAuthToken, redeemAuthToken, resetNeonAuthClient, sendMagicLink, signOut,
} from "../../src/lib/auth/neon-auth-client";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../src/lib/runtime-config/runtime-config";

const request = { email: "fan@example.com", callbackURL: "https://app.test/auth/callback" };

beforeEach(() => {
  // Hermetic baseline: neutralize any ambient Neon Auth base URL (e.g. a dev
  // machine's injected runtime config) so "unset" cases don't false-red. The
  // value now lives in the versioned runtime config global (#1013 AC1).
  vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, DEFAULT_RUNTIME_CONFIG);
  createAuthClient.mockReturnValue({ signIn: { magicLink }, getSession, signOut: sdkSignOut });
});

afterEach(() => {
  resetNeonAuthClient();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function configure(base = "https://auth.test/neondb/auth"): void {
  vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, neonAuthBaseUrl: base });
}

describe("neon auth magic link", () => {
  it("reports not configured when the base URL is unset", async () => {
    expect(await sendMagicLink(request)).toBe("not_configured");
    expect(magicLink).not.toHaveBeenCalled();
  });

  it("calls the official client's signIn.magicLink and returns sent on success", async () => {
    configure();
    magicLink.mockResolvedValue({ data: {}, error: null });
    expect(await sendMagicLink(request)).toBe("sent");
    expect(magicLink).toHaveBeenCalledWith(request);
  });

  it("returns the SDK error.message from an error envelope", async () => {
    configure();
    magicLink.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect(await sendMagicLink(request)).toEqual({ error: "boom" });
  });

  it("returns the thrown error.message when the client rejects", async () => {
    configure();
    magicLink.mockRejectedValue(new Error("network"));
    expect(await sendMagicLink(request)).toEqual({ error: "network" });
  });
});

describe("fetchAuthToken", () => {
  it("returns undefined when Neon Auth is not configured", async () => {
    expect(await fetchAuthToken()).toBeUndefined();
  });

  it("returns the JWT the SDK injects into getSession's session.token", async () => {
    configure();
    getSession.mockResolvedValue({ data: { session: { token: "aaa.bbb.ccc" } }, error: null });
    expect(await fetchAuthToken()).toBe("aaa.bbb.ccc");
  });

  it("ignores the opaque Better Auth session token that is not a JWT", async () => {
    configure();
    getSession.mockResolvedValue({ data: { session: { token: "EHyM6opaqueSession" } }, error: null });
    expect(await fetchAuthToken()).toBeUndefined();
  });

  it("reuses one SDK client for login, session, and token reads", async () => {
    configure();
    getSession.mockResolvedValue({ data: { session: { token: "aaa.bbb.ccc" } }, error: null });
    await fetchAuthToken();
    await fetchAuthToken();
    expect(createAuthClient).toHaveBeenCalledTimes(1);
  });

  it("builds the Neon Auth client with cross-origin credentials included", async () => {
    configure();
    getSession.mockResolvedValue({ data: { session: { token: "aaa.bbb.ccc" } }, error: null });
    await fetchAuthToken();
    expect(BetterAuthVanillaAdapter).toHaveBeenCalledWith({
      fetchOptions: { credentials: "include" },
    });
    expect(createAuthClient.mock.calls[0]?.[0]).toBe("https://auth.test/neondb/auth");
  });

  it("returns undefined when getSession reports no session", async () => {
    configure();
    getSession.mockResolvedValue({ data: null, error: null });
    expect(await fetchAuthToken()).toBeUndefined();
  });

  it("returns undefined when getSession throws", async () => {
    configure();
    getSession.mockRejectedValue(new Error("network"));
    expect(await fetchAuthToken()).toBeUndefined();
  });

});

describe("fetchAuthToken malformed session shapes", () => {
  it("returns undefined when the payload carries a non-object session", async () => {
    configure();
    getSession.mockResolvedValue({ data: { session: 42 }, error: null });
    expect(await fetchAuthToken()).toBeUndefined();
  });

  it("returns undefined when the session token is not a string", async () => {
    configure();
    getSession.mockResolvedValue({ data: { session: { token: 42 } }, error: null });
    expect(await fetchAuthToken()).toBeUndefined();
  });

  it("returns undefined when the session is null or carries no token field", async () => {
    configure();
    getSession.mockResolvedValue({ data: { session: null }, error: null });
    expect(await fetchAuthToken()).toBeUndefined();
    resetNeonAuthClient();
    getSession.mockResolvedValue({ data: { session: {} }, error: null });
    expect(await fetchAuthToken()).toBeUndefined();
  });
});

describe("redeemAuthToken", () => {
  it("keeps the SDK error.message from a failed getSession envelope", async () => {
    configure();
    getSession.mockResolvedValue({ data: null, error: { message: "Unauthorized" } });
    expect(await redeemAuthToken()).toEqual({ error: { message: "Unauthorized" } });
  });

  it("keeps the thrown error.message when getSession rejects", async () => {
    configure();
    getSession.mockRejectedValue(new Error("network"));
    expect(await redeemAuthToken()).toEqual({ error: { message: "network" } });
  });
});

describe("signOut", () => {
  it("answers true without touching the SDK when the base URL is unset", async () => {
    expect(await signOut()).toBe(true);
    expect(sdkSignOut).not.toHaveBeenCalled();
  });

  it("answers true when the SDK accepts the sign-out", async () => {
    configure();
    sdkSignOut.mockResolvedValue({ data: {}, error: null });
    expect(await signOut()).toBe(true);
    expect(sdkSignOut).toHaveBeenCalledTimes(1);
  });

  it("answers false on the SDK error envelope", async () => {
    configure();
    sdkSignOut.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect(await signOut()).toBe(false);
  });

  it("answers false when the SDK rejects", async () => {
    configure();
    sdkSignOut.mockRejectedValue(new Error("network"));
    expect(await signOut()).toBe(false);
  });
});
