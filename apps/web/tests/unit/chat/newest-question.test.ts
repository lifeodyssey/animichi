import { describe, expect, it } from "vitest";
import { newestQuestion } from "../../../src/features/chat/lib/newest-question";

describe("newestQuestion", () => {
  it("is the words of the last message the visitor sent", () => {
    expect(newestQuestion([
      { id: "1", role: "user", parts: [{ type: "text", text: "ユーフォ" }] },
      { id: "2", role: "user", parts: [{ type: "step-start" }, { type: "text", text: "ハルヒ" }] },
      { id: "3", role: "assistant", parts: [{ type: "text", text: "西宮です" }] },
    ])).toBe("ハルヒ");
  });

  it("is nothing on a page where the visitor has said nothing", () => {
    expect(newestQuestion([{ id: "1", role: "assistant", parts: [] }])).toBeUndefined();
  });
});
