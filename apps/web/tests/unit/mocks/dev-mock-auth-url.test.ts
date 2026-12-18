import { afterEach, describe, expect, it, vi } from "vitest";
import { mockSignedInUrl } from "../../../src/lib/auth/dev-mock-auth-url";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("dev mock signed-in URL builder", () => {
  it("uses the fallback path during server rendering", () => {
    expect(mockSignedInUrl("/routes/r-1?hl=ja")).toBe("/routes/r-1?hl=ja&mockAuth=signed-in");
    expect(mockSignedInUrl()).toBe("/?mockAuth=signed-in");
  });

  it("rewrites the current browser URL while preserving path, query and hash", () => {
    vi.stubGlobal("window", {
      location: { href: "http://localhost:3000/routes/r-1?hl=ja&keep=1&mockAuth=signed-out#steps" },
    });
    expect(mockSignedInUrl("/ignored")).toBe("/routes/r-1?hl=ja&keep=1&mockAuth=signed-in#steps");
  });
});
