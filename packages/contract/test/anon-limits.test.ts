import { describe, expect, it } from "vitest";
import {
  ANON_BUDGET_EXHAUSTED_CODE,
  ANON_QUOTA_EXHAUSTED_CODE,
  AnonLimitErrorEnvelope,
  AnonQuotaExhaustedData,
  readQuotaResetsAt,
  USER_BUDGET_EXHAUSTED_CODE,
  USER_QUOTA_EXHAUSTED_CODE,
  UserLimitErrorEnvelope,
  readUserQuotaResetsAt,
} from "../src/error-registry.js";

describe("anonymous-limit wire codes", () => {
  it("pins the literals every tier has to agree on", () => {
    expect(ANON_BUDGET_EXHAUSTED_CODE).toBe("anon_budget_exhausted");
    expect(ANON_QUOTA_EXHAUSTED_CODE).toBe("anon_quota_exhausted");
  });

  it("keeps the two limits distinct so one banner cannot answer for the other", () => {
    expect(ANON_QUOTA_EXHAUSTED_CODE).not.toBe(ANON_BUDGET_EXHAUSTED_CODE);
  });
});

describe("anonymous quota rejection payload", () => {
  it("accepts an offset-bearing ISO reset instant", () => {
    const parsed = AnonQuotaExhaustedData.parse({ quota_resets_at: "2026-07-29T00:00:00Z" });
    expect(parsed.quota_resets_at).toBe("2026-07-29T00:00:00Z");
  });

  it("rejects a bare date, which cannot name an instant the client can wait for", () => {
    expect(AnonQuotaExhaustedData.safeParse({ quota_resets_at: "2026-07-29" }).success).toBe(false);
  });

  it("requires the reset instant — a lock with no exit is the bug it prevents", () => {
    expect(AnonQuotaExhaustedData.safeParse({}).success).toBe(false);
  });
});

describe("the full anonymous-limit 403 envelope", () => {
  it("accepts the quota rejection with quota_resets_at nested under data", () => {
    const parsed = AnonLimitErrorEnvelope.parse({
      error: {
        code: ANON_QUOTA_EXHAUSTED_CODE,
        message: "quota spent",
        action: "login",
        data: { quota_resets_at: "2026-07-30T00:00:00Z" },
      },
    });
    expect(parsed.error.data.quota_resets_at).toBe("2026-07-30T00:00:00Z");
  });

  it("accepts the budget rejection with no data field at all", () => {
    const parsed = AnonLimitErrorEnvelope.parse({
      error: { code: ANON_BUDGET_EXHAUSTED_CODE, message: "budget spent", action: "login" },
    });
    expect(parsed.error.data).toBeUndefined();
  });
});

describe("readQuotaResetsAt — the one blessed extraction site", () => {
  it("reads quota_resets_at out of a quota rejection body", () => {
    const body = {
      error: {
        code: ANON_QUOTA_EXHAUSTED_CODE,
        message: "quota spent",
        action: "login",
        data: { quota_resets_at: "2026-07-30T00:00:00Z" },
      },
    };
    expect(readQuotaResetsAt(body)).toBe("2026-07-30T00:00:00Z");
  });

  it("returns undefined for a budget rejection body (no data field)", () => {
    const body = {
      error: { code: ANON_BUDGET_EXHAUSTED_CODE, message: "budget spent", action: "login" },
    };
    expect(readQuotaResetsAt(body)).toBeUndefined();
  });

  it("returns undefined for a body that doesn't parse as the envelope at all", () => {
    expect(readQuotaResetsAt({ nothing: "here" })).toBeUndefined();
    expect(readQuotaResetsAt(null)).toBeUndefined();
    expect(readQuotaResetsAt("not even an object")).toBeUndefined();
  });
});

describe("user-limit wire codes", () => {
  it("pins the literals every tier has to agree on", () => {
    expect(USER_BUDGET_EXHAUSTED_CODE).toBe("user_budget_exhausted");
    expect(USER_QUOTA_EXHAUSTED_CODE).toBe("user_quota_exhausted");
  });

  it("keeps the user limits distinct from each other and from the anonymous pair", () => {
    expect(USER_QUOTA_EXHAUSTED_CODE).not.toBe(USER_BUDGET_EXHAUSTED_CODE);
    expect(USER_QUOTA_EXHAUSTED_CODE).not.toBe(ANON_QUOTA_EXHAUSTED_CODE);
    expect(USER_BUDGET_EXHAUSTED_CODE).not.toBe(ANON_BUDGET_EXHAUSTED_CODE);
  });
});

describe("the full user-limit 403 envelope", () => {
  it("accepts the quota rejection with the reset instant nested under data", () => {
    const parsed = UserLimitErrorEnvelope.parse({
      error: {
        code: USER_QUOTA_EXHAUSTED_CODE,
        message: "quota spent",
        action: "byok",
        data: { quota_resets_at: "2026-07-30T00:00:00Z" },
      },
    });
    expect(parsed.error.data.quota_resets_at).toBe("2026-07-30T00:00:00Z");
  });

  it("requires the reset instant on the budget rejection too — both gates share one recovery instant", () => {
    expect(
      UserLimitErrorEnvelope.safeParse({
        error: { code: USER_BUDGET_EXHAUSTED_CODE, message: "budget spent", action: "byok" },
      }).success,
    ).toBe(false);
  });

  it("does not accept the anonymous pair's login action", () => {
    expect(
      UserLimitErrorEnvelope.safeParse({
        error: {
          code: USER_QUOTA_EXHAUSTED_CODE,
          message: "quota spent",
          action: "login",
          data: { quota_resets_at: "2026-07-30T00:00:00Z" },
        },
      }).success,
    ).toBe(false);
  });
});

describe("readUserQuotaResetsAt — the signed-in extraction site", () => {
  it("reads quota_resets_at out of either user-limit rejection body", () => {
    const quotaBody = {
      error: {
        code: USER_QUOTA_EXHAUSTED_CODE,
        message: "quota spent",
        action: "byok",
        data: { quota_resets_at: "2026-07-30T00:00:00Z" },
      },
    };
    const budgetBody = {
      error: {
        code: USER_BUDGET_EXHAUSTED_CODE,
        message: "budget spent",
        action: "byok",
        data: { quota_resets_at: "2026-07-30T00:00:00Z" },
      },
    };
    expect(readUserQuotaResetsAt(quotaBody)).toBe("2026-07-30T00:00:00Z");
    expect(readUserQuotaResetsAt(budgetBody)).toBe("2026-07-30T00:00:00Z");
  });

  it("returns undefined for an anonymous body, which keeps the two banners honest", () => {
    const anonBody = {
      error: {
        code: ANON_QUOTA_EXHAUSTED_CODE,
        message: "quota spent",
        action: "login",
        data: { quota_resets_at: "2026-07-30T00:00:00Z" },
      },
    };
    expect(readUserQuotaResetsAt(anonBody)).toBeUndefined();
  });
});
