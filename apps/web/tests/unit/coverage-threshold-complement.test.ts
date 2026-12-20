import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import config from "../../vitest.config";

const NON_CORE_GLOB =
  "!(src/api/**/*.{ts,tsx}|src/lib/**/*.{ts,tsx}|src/features/**/lib/**/*.{ts,tsx})";
type Picomatch = (pattern: string) => (path: string) => boolean;
const requireFromVitest = createRequire(import.meta.resolve("vitest"));
const picomatch = requireFromVitest("picomatch") as Picomatch;

describe("web coverage threshold complement", () => {
  it("uses Vitest's picomatch semantics to isolate non-core files", () => {
    const thresholds = config.test?.coverage?.thresholds as Record<string, unknown> | undefined;
    expect(thresholds?.[NON_CORE_GLOB]).toEqual({
      statements: expect.any(Number),
      branches: expect.any(Number),
      functions: expect.any(Number),
      lines: expect.any(Number),
    });

    const isNonCore = picomatch(NON_CORE_GLOB);
    expect(
      ["src/api/client.ts", "src/lib/auth/session.ts", "src/features/chat/lib/state.ts"].map((file) => isNonCore(file)),
    ).toEqual([false, false, false]);
    expect(["src/components/Button.tsx", "src/routes/index.tsx", "src/router.tsx"].map((file) => isNonCore(file))).toEqual([
      true,
      true,
      true,
    ]);
  });
});
