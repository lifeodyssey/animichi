import { describe, expect, it, vi } from "vitest";

import {
  defaultGuestTokenStorage,
  readGuestToken,
  writeGuestToken,
  type GuestTokenStorage,
} from "../../src/lib/guest-token-storage";

const KEY = "animichi.v2.guestToken";

function memoryStorage(): GuestTokenStorage & { readonly values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
}

function throwingStorage(): GuestTokenStorage {
  return {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
  };
}

describe("defaultGuestTokenStorage", () => {
  it("returns undefined when localStorage is absent (SSR)", () => {
    vi.stubGlobal("localStorage", undefined);
    try {
      expect(defaultGuestTokenStorage()).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("returns undefined when accessing localStorage throws (private mode)", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => undefined,
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => {
        throw new Error("denied");
      },
    });
    try {
      expect(defaultGuestTokenStorage()).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("returns the browser storage when available", () => {
    const backing = memoryStorage();
    vi.stubGlobal("localStorage", backing);
    try {
      expect(defaultGuestTokenStorage()).toBe(backing);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("readGuestToken", () => {
  it("returns undefined for undefined or null storage", () => {
    expect(readGuestToken(undefined, KEY)).toBeUndefined();
    expect(readGuestToken(null, KEY)).toBeUndefined();
  });

  it("returns undefined for missing or empty values", () => {
    const storage = memoryStorage();
    expect(readGuestToken(storage, KEY)).toBeUndefined();
    storage.values.set(KEY, "");
    expect(readGuestToken(storage, KEY)).toBeUndefined();
  });

  it("returns the persisted token", () => {
    const storage = memoryStorage();
    storage.values.set(KEY, "token-1");
    expect(readGuestToken(storage, KEY)).toBe("token-1");
  });

  it("returns undefined when getItem throws", () => {
    expect(readGuestToken(throwingStorage(), KEY)).toBeUndefined();
  });
});

describe("writeGuestToken", () => {
  it("no-ops for undefined or null storage", () => {
    expect(() => {
      writeGuestToken(undefined, KEY, "t");
    }).not.toThrow();
    expect(() => {
      writeGuestToken(null, KEY, "t");
    }).not.toThrow();
  });

  it("persists the token", () => {
    const storage = memoryStorage();
    writeGuestToken(storage, KEY, "token-2");
    expect(storage.values.get(KEY)).toBe("token-2");
  });

  it("swallows setItem failures", () => {
    expect(() => {
      writeGuestToken(throwingStorage(), KEY, "t");
    }).not.toThrow();
  });
});
