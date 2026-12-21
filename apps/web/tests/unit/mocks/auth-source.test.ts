/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyMockAuthQuery,
  currentMockAuthMode,
  isMockSignedIn,
  mockAuthSource,
  parseMockAuthMode,
  resolveMockAuthMode,
  setMockAuthMode,
} from "../../../src/mocks/auth-source";
import { MOCK_AUTH_STORAGE_KEY } from "../../../src/mocks/data";
import { loadDevMockAuthSource } from "../../../src/lib/auth/neon-auth";

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  window.history.replaceState({}, "", "/");
  vi.restoreAllMocks();
});

describe("mock auth source", () => {
  it("parses only the two documented modes", () => {
    expect(parseMockAuthMode("signed-in")).toBe("signed-in");
    expect(parseMockAuthMode("signed-out")).toBe("signed-out");
    expect(parseMockAuthMode("other")).toBeUndefined();
    expect(parseMockAuthMode(null)).toBeUndefined();
  });

  it("lets the query parameter win over stored state", () => {
    expect(resolveMockAuthMode("?mockAuth=signed-out", "signed-in")).toBe("signed-out");
    expect(resolveMockAuthMode("?mockAuth=signed-in", "signed-out")).toBe("signed-in");
    expect(resolveMockAuthMode("", "signed-out")).toBe("signed-out");
    expect(resolveMockAuthMode("?mockAuth=bogus", "bogus")).toBe("signed-in");
  });

  it("persists query and explicit mode into sessionStorage", () => {
    applyMockAuthQuery("?mockAuth=signed-out");
    expect(sessionStorage.getItem(MOCK_AUTH_STORAGE_KEY)).toBe("signed-out");
    expect(currentMockAuthMode()).toBe("signed-out");
    expect(isMockSignedIn()).toBe(false);
    setMockAuthMode("signed-in");
    expect(isMockSignedIn()).toBe(true);
    applyMockAuthQuery("?mockAuth=bogus");
    expect(sessionStorage.getItem(MOCK_AUTH_STORAGE_KEY)).toBe("signed-in");
  });

  it("survives unavailable sessionStorage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    expect(currentMockAuthMode()).toBe("signed-in");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
    expect(() => { setMockAuthMode("signed-out"); }).not.toThrow();
  });

  it("loads the dev mock auth source through the compile-gated loader", async () => {
    await expect(loadDevMockAuthSource()).resolves.toBe(mockAuthSource);
  });

  it("mints a stable JWT when signed in and refuses when signed out", async () => {
    await expect(mockAuthSource.sendMagicLink({ email: "dev@example.com", callbackURL: "/" })).resolves.toBe("sent");
    const signedIn = await mockAuthSource.redeemAuthToken();
    expect("token" in signedIn).toBe(true);
    const encoded = (signedIn as { token: string }).token.split(".").slice(1, 2).join("");
    const payload: unknown = JSON.parse(atob(encoded.padEnd(44, "=")));
    expect(payload).toMatchObject({ exp: 4102444800, sub: "dev-mock-user" });
    await expect(mockAuthSource.fetchAuthToken()).resolves.toContain(".");
    setMockAuthMode("signed-out");
    const signedOut = await mockAuthSource.redeemAuthToken();
    expect("error" in signedOut).toBe(true);
    await expect(mockAuthSource.fetchAuthToken()).resolves.toBeUndefined();
  });
});

describe("mock auth source sign-out", () => {
  it("resolves true and flips the session to signed-out, like the real adapter", async () => {
    /* The mock must behave like the real adapter: a sign-out that leaves the
     * visitor signed in is a lie no copy can explain. */
    setMockAuthMode("signed-in");
    await expect(mockAuthSource.signOut()).resolves.toBe(true);
    expect(isMockSignedIn()).toBe(false);
  });
});

describe("mock auth source server fallback", () => {
  it("resolves signed-in on the server when window is unavailable", () => {
    vi.stubGlobal("window", undefined);
    expect(currentMockAuthMode()).toBe("signed-in");
  });
});
