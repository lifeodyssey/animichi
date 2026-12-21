import { describe, expect, it } from "vitest";
import {
  GUEST_TOKEN_HEADER,
  GUEST_TOKEN_STORAGE_KEY,
  createEdgeHttpWorkbenchGateway,
  type GuestTokenStorage,
} from "../../../src/platform/workbench/edge-http";

function memoryStorage(): { readonly storage: GuestTokenStorage; readonly values: Map<string, string>; readonly writes: string[] } {
  const values = new Map<string, string>();
  const writes: string[] = [];
  return {
    values,
    writes,
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); writes.push(key); },
    },
  };
}

function authFetch(seen: string[]): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return (input, init) => {
    const token = new Request(input, init).headers.get(GUEST_TOKEN_HEADER) ?? "";
    seen.push(token);
    return Promise.resolve(Response.json({ status: "signed_out" }));
  };
}

describe("edge-http guest capability persistence", () => {
  it("persists the guest token under the named key and reuses it after a simulated reload", async () => {
    const { storage, values, writes } = memoryStorage();
    const seen: string[] = [];
    const first = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: authFetch(seen), storage });
    await first.readAuthStatus();
    expect(seen[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(writes).toEqual([GUEST_TOKEN_STORAGE_KEY]);
    expect(values.get(GUEST_TOKEN_STORAGE_KEY)).toBe(seen[0]);

    const reloaded = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: authFetch(seen), storage });
    await reloaded.readAuthStatus();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(seen[0]);
    expect(writes).toEqual([GUEST_TOKEN_STORAGE_KEY]);
  });

  it("prefers an injected token and falls back to memory when storage throws", async () => {
    const broken: GuestTokenStorage = {
      getItem: () => { throw new Error("storage blocked"); },
      setItem: () => { throw new Error("storage blocked"); },
    };
    const seen: string[] = [];
    const fallback = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: authFetch(seen), storage: broken });
    await fallback.readAuthStatus();
    expect(seen[0]).toMatch(/^[0-9a-f]{64}$/);

    const injected = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test", fetchImpl: authFetch(seen), storage: broken, guestToken: "explicit-token",
    });
    await injected.readAuthStatus();
    expect(seen[1]).toBe("explicit-token");
  });

  it("keeps the token in memory when localStorage is unavailable or inaccessible", async () => {
    const seen: string[] = [];
    const memoryOnly = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: authFetch(seen), storage: null });
    await memoryOnly.readAuthStatus();
    expect(seen[0]).toMatch(/^[0-9a-f]{64}$/);

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => { throw new Error("localStorage blocked"); },
    });
    try {
      const inaccessible = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: authFetch(seen) });
      await inaccessible.readAuthStatus();
      expect(seen[1]).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });
});
