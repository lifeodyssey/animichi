/**
 * SUT: `newestAnsweredQuestion` (src/features/chat/lib/newest-question.ts) —
 * the terminal-state question the composer masks its echo against. It must
 * name the newest user question that an assistant message actually follows,
 * never one still unanswered.
 *
 * test-type: unit.
 */

import { describe, expect, it } from "vitest";
import { newestAnsweredQuestion } from "../../../src/features/chat/lib/newest-question";

function user(text: string, id = `u-${text}`) {
  return { id, role: "user" as const, parts: [{ type: "text" as const, text }] };
}

function assistant(text: string, id = `a-${text}`) {
  return { id, role: "assistant" as const, parts: [{ type: "text" as const, text }] };
}

describe("newestAnsweredQuestion", () => {
  it("is undefined with no messages at all", () => {
    expect(newestAnsweredQuestion([])).toBeUndefined();
  });

  it("is undefined while the newest question has no answer yet", () => {
    expect(newestAnsweredQuestion([user("京都へ")])).toBeUndefined();
  });

  it("names the question once its answer exists", () => {
    expect(newestAnsweredQuestion([user("京都へ"), assistant("宇治です")])).toBe("京都へ");
  });

  it("names the newer of two answered questions", () => {
    const messages = [user("first"), assistant("one"), user("second"), assistant("two")];
    expect(newestAnsweredQuestion(messages)).toBe("second");
  });

  it("still names the older answered question while the new one waits", () => {
    const messages = [user("first"), assistant("one"), user("second")];
    expect(newestAnsweredQuestion(messages)).toBe("first");
  });

  it("joins multi-part text the way the bubble reads", () => {
    const question = { ...user(""), parts: [{ type: "text" as const, text: "宇治" }, { type: "text" as const, text: "橋" }] };
    expect(newestAnsweredQuestion([question, assistant("ok")])).toBe("宇治橋");
  });
});
