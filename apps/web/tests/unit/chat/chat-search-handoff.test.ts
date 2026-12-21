import { describe, expect, it } from "vitest";
import { parseChatSearch } from "../../../src/features/chat/search";

describe("parseChatSearch — the Point-directory handoff keys", () => {
  it("round-trips a canonical digit-string bangumiId unchanged", () => {
    expect(parseChatSearch({ bangumiId: "123" }).bangumiId).toBe("123");
  });

  it("normalizes the number the default JSON parser decodes from ?bangumiId=123", () => {
    expect(parseChatSearch({ bangumiId: 123 }).bangumiId).toBe("123");
  });

  it("unwraps the JSON-quoted form the typed navigate serialization emits", () => {
    expect(parseChatSearch({ bangumiId: '"123"' }).bangumiId).toBe("123");
  });

  it("drops a non-numeric bangumiId — a corrupt deep link is not a valid work id", () => {
    expect(parseChatSearch({ bangumiId: "abc" }).bangumiId).toBeUndefined();
    expect(parseChatSearch({ bangumiId: "12x3" }).bangumiId).toBeUndefined();
  });

  it("drops non-positive numbers", () => {
    expect(parseChatSearch({ bangumiId: 0 }).bangumiId).toBeUndefined();
    expect(parseChatSearch({ bangumiId: -5 }).bangumiId).toBeUndefined();
  });

  it("round-trips the comma-joined pointIds verbatim", () => {
    expect(parseChatSearch({ pointIds: "p1,p2,p3" }).pointIds).toBe("p1,p2,p3");
  });

  it("a lone all-digit point id decoded as a number normalizes back to its string", () => {
    expect(parseChatSearch({ pointIds: 12345 }).pointIds).toBe("12345");
  });

  it("non-positive or fractional pointIds numbers drop instead of forging an id", () => {
    expect(parseChatSearch({ pointIds: 0 }).pointIds).toBeUndefined();
    expect(parseChatSearch({ pointIds: -7 }).pointIds).toBeUndefined();
    expect(parseChatSearch({ pointIds: 1.5 }).pointIds).toBeUndefined();
  });

  it("a numeric bangumiId that is not an integer drops as well", () => {
    expect(parseChatSearch({ bangumiId: 12.5 }).bangumiId).toBeUndefined();
  });

  it("round-trips the whole handoff triple alongside the existing keys", () => {
    const parsed = parseChatSearch({ q: "kyoto", bangumiId: "12345", pointIds: "a,b" });
    expect(parsed).toEqual({ q: "kyoto", session: undefined, route: undefined, bangumiId: "12345", pointIds: "a,b" });
  });

  it("missing handoff keys stay undefined, never empty strings", () => {
    const parsed = parseChatSearch({});
    expect(parsed.bangumiId).toBeUndefined();
    expect(parsed.pointIds).toBeUndefined();
  });
});
