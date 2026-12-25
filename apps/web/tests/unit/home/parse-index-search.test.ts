/**
 * @vitest-environment node
 *
 * SUT: `parseIndexSearch` — the `/` welcome pin. Only the exact "1" string
 * or numeric 1 pins the curtain; everything else drops the key entirely so
 * a stray ?welcome=0 never suppresses the first-visit experience.
 */
import { describe, expect, it } from "vitest";

type ValidateSearch = (search: Record<string, unknown>) => unknown;

async function validator(): Promise<ValidateSearch> {
  const mod = await import("../../../src/routes/index");
  const validateSearch: unknown = mod.Route.options.validateSearch;
  if (typeof validateSearch !== "function") throw new Error("validator is not a function");
  /* The router validator union's function variant is the exact contract
   * TanStack invokes against the location search; narrowing to it here
   * exercises the same code navigation does. */
  return validateSearch as ValidateSearch;
}

describe("parseIndexSearch welcome pin", () => {
  it("parses only the exact truthy pin", async () => {
    const validate = await validator();
    expect(validate({ welcome: "1" })).toEqual({ welcome: 1 });
    expect(validate({ welcome: 1 })).toEqual({ welcome: 1 });
    expect(validate({ welcome: "0" })).toEqual({});
    expect(validate({})).toEqual({});
    expect(validate({ welcome: true })).toEqual({});
  });
});
