/**
 * @vitest-environment jsdom
 *
 * Pure helpers of the account feature (FE-T3C): the BYOK failure vocabulary
 * plus the default-model rules owned by the chat settings hook (the single
 * source the dialog harness shares), the saved-route row derivations, the JWT
 * email projection. Test behavior, not implementation: each case answers
 * one user-visible fact.
 */
import { describe, expect, it } from "vitest";
import { failureCopyKey, providerCopyKey } from "../../../src/features/account/lib/byok-view";
import { defaultModelFor, modelAfterSwitch } from "../../../src/features/chat/use-byok-settings";
import { accountViewOf, emailClaimOf } from "../../../src/features/account/lib/account-identity";
import { coverFromItinerary, formatUpdatedAt, rowFromWire, rowIsDraft } from "../../../src/features/account/lib/saved-route-rows";

function jwtWith(payload: object): string {
  const encode = (value: object) => btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
  return `${encode({ alg: "EdDSA" })}.${encode(payload)}.signature`;
}

describe("byok-view helpers", () => {
  it("maps every failure kind onto a copy key", () => {
    expect(failureCopyKey("key_required")).toBe("errorKeyRequired");
    expect(failureCopyKey("key_invalid")).toBe("errorKeyInvalid");
    expect(failureCopyKey("model_required")).toBe("errorModelRequired");
    expect(failureCopyKey("base_url_invalid")).toBe("errorBaseUrlInvalid");
    expect(failureCopyKey("credential_rejected")).toBe("errorCredentialRejected");
    expect(failureCopyKey("unreachable")).toBe("errorUnreachable");
    expect(failureCopyKey("requires_login")).toBe("errorRequiresLogin");
    expect(failureCopyKey("probe_failed")).toBe("errorProbeFailed");
  });

  it("pre-fills the named default for anthropic and gemini, blank for openai-compatible", () => {
    expect(defaultModelFor("anthropic")).toBe("claude-sonnet-4-5");
    expect(defaultModelFor("gemini")).toBe("gemini-2.5-flash");
    expect(defaultModelFor("openai-compatible")).toBe("");
  });

  it("keeps a hand-entered model across a provider switch", () => {
    expect(modelAfterSwitch("gemini", "my-own-model")).toBe("my-own-model");
    expect(modelAfterSwitch("gemini", "claude-sonnet-4-5")).toBe("gemini-2.5-flash");
    expect(modelAfterSwitch("anthropic", "")).toBe("claude-sonnet-4-5");
  });

  it("names every provider family", () => {
    expect(providerCopyKey("anthropic")).toBe("providerAnthropic");
    expect(providerCopyKey("gemini")).toBe("providerGemini");
    expect(providerCopyKey("openai-compatible")).toBe("providerOpenaiCompatible");
  });
});

describe("saved-route row derivations", () => {
  const wire = { id: "aa1b2c3d-4e5f-4678-89ab-cdef01234567", title: "宇治", point_ids: ["a", "b", "c"], status: "saved" as const, saved_at: null, updated_at: "2026-12-15T09:24:00Z" };

  it("derives the stop count from the wire point ids and leaves enrichment empty", () => {
    const row = rowFromWire(wire);
    expect(row.stopCount).toBe(3);
    expect(row.bangumiBadges).toEqual([]);
    expect(row.transitMinutes).toBeUndefined();
    expect(row.walkMinutes).toBeUndefined();
  });

  it("only a draft resumes into its conversation", () => {
    expect(rowIsDraft({ status: "draft" })).toBe(true);
    expect(rowIsDraft({ status: "saved" })).toBe(false);
    expect(rowIsDraft({ status: "completed" })).toBe(false);
  });

  it("formats a parseable timestamp in the locale's short form", () => {
    expect(formatUpdatedAt("2026-12-15T09:24:00Z", "en")).toContain("Dec");
    expect(formatUpdatedAt("2026-12-15T09:24:00Z", "en")).toContain("2026");
  });

  it("renders an unparseable timestamp as the raw wire text, never a lie", () => {
    expect(formatUpdatedAt("not-a-date", "en")).toBe("not-a-date");
  });
});

describe("account-identity helpers", () => {
  it("extracts the email claim of a well-formed session JWT", () => {
    expect(emailClaimOf(jwtWith({ email: "kitsune@example.jp", sub: "u_1" }))).toBe("kitsune@example.jp");
  });

  it("degrades to undefined for malformed tokens and missing claims", () => {
    expect(emailClaimOf("")).toBeUndefined();
    expect(emailClaimOf("only-one-segment")).toBeUndefined();
    expect(emailClaimOf("a.not-json.c")).toBeUndefined();
    expect(emailClaimOf(jwtWith({ sub: "u_1" }))).toBeUndefined();
    expect(emailClaimOf(jwtWith({ email: "" }))).toBeUndefined();
    expect(emailClaimOf(jwtWith({ email: 42 }))).toBeUndefined();
    expect(emailClaimOf(jwtWith({ email: null }))).toBeUndefined();
  });

  it("maps the three auth postures onto the dialog's account view", () => {
    expect(accountViewOf("pending", undefined)).toEqual({ kind: "pending" });
    expect(accountViewOf("anonymous", undefined)).toEqual({ kind: "guest" });
    expect(accountViewOf("authenticated", "kitsune@example.jp")).toEqual({ kind: "signed_in", label: "kitsune@example.jp" });
    expect(accountViewOf("authenticated", undefined)).toEqual({ kind: "signed_in", label: undefined });
  });
});

describe("coverFromItinerary precedence", () => {
  it("prefers the itinerary cover, falls back to the lead still, and stays honest when neither exists", () => {
    expect(coverFromItinerary(undefined)).toBeUndefined();
    expect(coverFromItinerary({ cover_url: "/cover.webp", ordered_points: [] })).toBe("/cover.webp");
    expect(coverFromItinerary({ cover_url: "", ordered_points: [{ screenshot_url: "/still.webp" }] })).toBe("/still.webp");
    expect(coverFromItinerary({ ordered_points: [{ screenshot_url: "/still.webp" }] })).toBe("/still.webp");
    expect(coverFromItinerary({ cover_url: "", ordered_points: [] })).toBeUndefined();
    expect(coverFromItinerary({ ordered_points: [{ screenshot_url: "" }] })).toBeUndefined();
  });
});
