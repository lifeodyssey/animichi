/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createAuthClient, getSession } = vi.hoisted(() => ({
  createAuthClient: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("@neondatabase/auth", () => ({ createAuthClient }));
vi.mock("@neondatabase/auth/vanilla", () => ({ BetterAuthVanillaAdapter: vi.fn(() => vi.fn()) }));

import {
  fetchAuthToken, isNeonAuthConfigured, redeemAuthToken, resetAuthSessionSource, sendMagicLink, signOutSession,
} from "../../src/lib/auth/neon-auth";
import { resetNeonAuthClient } from "../../src/lib/auth/neon-auth-client";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../src/lib/runtime-config/runtime-config";

const request = { email: "fan@example.com", callbackURL: "https://app.test/auth/callback" };

beforeEach(() => {
  vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, DEFAULT_RUNTIME_CONFIG);
  createAuthClient.mockReturnValue({ signIn: { magicLink: vi.fn() }, getSession });
});

afterEach(() => {
  resetAuthSessionSource();
  resetNeonAuthClient();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function configure(): void {
  vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, {
    ...DEFAULT_RUNTIME_CONFIG,
    neonAuthBaseUrl: "https://auth.test/neondb/auth",
  });
}

/** Rebind after the environment flag changes: the source is resolved once and cached. */
function renderOnServer(): void {
  vi.stubEnv("SSR", true);
  resetAuthSessionSource();
}

describe("neon auth configuration", () => {
  it("is unconfigured when the runtime config carries no base URL", () => {
    expect(isNeonAuthConfigured()).toBe(false);
  });

  it("is configured once the runtime config names a base URL", () => {
    configure();
    expect(isNeonAuthConfigured()).toBe(true);
  });
});

describe("unconfigured short-circuit", () => {
  it("answers all four auth verbs without constructing the SDK client when unconfigured", async () => {
    expect(isNeonAuthConfigured()).toBe(false);
    expect(await fetchAuthToken()).toBeUndefined();
    expect(await sendMagicLink(request)).toBe("not_configured");
    expect(await redeemAuthToken()).toEqual({ error: { message: "" } });
    expect(await signOutSession()).toBe(true);
    expect(createAuthClient).not.toHaveBeenCalled();
  });

  it("fetchAuthToken still reads through the SDK client once configured", async () => {
    configure();
    getSession.mockResolvedValue({ data: { session: { token: "aaa.bbb.ccc" } }, error: null });
    expect(await fetchAuthToken()).toBe("aaa.bbb.ccc");
    expect(createAuthClient).toHaveBeenCalledTimes(1);
  });

  it("a later configuration still loads the real client — the negative binding is never cached", async () => {
    expect(await fetchAuthToken()).toBeUndefined();
    expect(createAuthClient).not.toHaveBeenCalled();
    configure();
    getSession.mockResolvedValue({ data: { session: { token: "aaa.bbb.ccc" } }, error: null });
    expect(await fetchAuthToken()).toBe("aaa.bbb.ccc");
    expect(createAuthClient).toHaveBeenCalledTimes(1);
  });
});

describe("browser binding", () => {
  it("reads a token through the Neon Auth SDK client", async () => {
    configure();
    getSession.mockResolvedValue({ data: { session: { token: "aaa.bbb.ccc" } }, error: null });
    expect(await fetchAuthToken()).toBe("aaa.bbb.ccc");
  });

  it("resolves the bound source once and reuses it for later reads", async () => {
    configure();
    getSession.mockResolvedValue({ data: { session: { token: "aaa.bbb.ccc" } }, error: null });
    await fetchAuthToken();
    await fetchAuthToken();
    expect(createAuthClient).toHaveBeenCalledTimes(1);
  });
});

// The SDK mints a BroadcastChannel tab id with `crypto.randomUUID()` at module scope, which
// workerd refuses outside an I/O context. SSR therefore binds to the signed-out session, and
// a Worker never had a cookie jar to read a real one from anyway.
describe("server binding", () => {
  it("never reaches the SDK for a token, even with Neon Auth configured", async () => {
    configure();
    renderOnServer();
    expect(await fetchAuthToken()).toBeUndefined();
    expect(createAuthClient).not.toHaveBeenCalled();
  });

  it("never reaches the SDK for a magic link, even with Neon Auth configured", async () => {
    configure();
    renderOnServer();
    expect(await sendMagicLink(request)).toBe("not_configured");
    expect(createAuthClient).not.toHaveBeenCalled();
  });

  it("redeems no session token", async () => {
    configure();
    renderOnServer();
    expect(await redeemAuthToken()).toEqual({ error: { message: "" } });
  });

  it("never reaches the SDK for a sign-out and answers false", async () => {
    configure();
    renderOnServer();
    expect(await signOutSession()).toBe(false);
    expect(createAuthClient).not.toHaveBeenCalled();
  });
});

describe("sign-out through the port", () => {
  it("answers the SDK binding's verdict in the browser", async () => {
    configure();
    createAuthClient.mockReturnValue({ signIn: { magicLink: vi.fn() }, getSession, signOut: vi.fn(() => Promise.resolve({ data: {}, error: null })) });
    expect(await signOutSession()).toBe(true);
  });
});

describe("dev-mock binding", () => {
  it("binds the mock source when the flag module reports mock mode", async () => {
    vi.doMock("../../src/lib/auth/mock-mode-flag", () => ({ MOCK_MODE_ENABLED: true }));
    vi.resetModules();
    const fresh = await import("../../src/lib/auth/neon-auth");
    fresh.resetAuthSessionSource();
    expect(await fresh.signOutSession()).toBe(true);
    vi.doUnmock("../../src/lib/auth/mock-mode-flag");
    vi.resetModules();
  });
});
