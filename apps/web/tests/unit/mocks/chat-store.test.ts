/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MOCK_CHAT_STORE_KEY,
  loadMockChatStore,
  mockChatMessages,
  saveMockChatTurn,
} from "../../../src/mocks/chat-store";
import { resetMockSessionMemory } from "../../../src/lib/dev-mock-session-storage";
import type { ChatEnvelopeWire } from "../../../src/mocks/wire";

function envelope(title: string, message = "reply"): ChatEnvelopeWire {
  return {
    intent: "search_bangumi", success: true, status: "ok", message, data: {},
    session_id: "s", revision: 1, generated_title: title,
  };
}

const VALID_SESSION = {
  session_id: "s", title: "t", first_query: "q", created_at: "c", updated_at: "u",
  messages: [{ role: "user", content: "hello", created_at: "c" }],
};

function emptySeed() {
  return { sessions: {} };
}

beforeEach(() => {
  globalThis.sessionStorage.clear();
  resetMockSessionMemory();
});

describe("mock chat store persistence", () => {
  it("reuses a valid stored session map and seeds missing or malformed storage", () => {
    globalThis.sessionStorage.setItem(MOCK_CHAT_STORE_KEY, JSON.stringify({ sessions: { s: VALID_SESSION } }));
    const seed = vi.fn(emptySeed);
    expect(loadMockChatStore(seed).sessions.s?.title).toBe("t");
    expect(seed).not.toHaveBeenCalled();

    const malformed = [
      "{bad", "null", "[]", JSON.stringify({ sessions: null }), JSON.stringify({ sessions: { bad: null } }),
      JSON.stringify({ sessions: { bad: { ...VALID_SESSION, session_id: 1 } } }),
      JSON.stringify({ sessions: { bad: { ...VALID_SESSION, title: 1 } } }),
      JSON.stringify({ sessions: { bad: { ...VALID_SESSION, first_query: 1 } } }),
      JSON.stringify({ sessions: { bad: { ...VALID_SESSION, created_at: 1 } } }),
      JSON.stringify({ sessions: { bad: { ...VALID_SESSION, updated_at: 1 } } }),
      JSON.stringify({ sessions: { bad: { ...VALID_SESSION, messages: "nope" } } }),
      JSON.stringify({ sessions: { bad: { ...VALID_SESSION, messages: [null] } } }),
      JSON.stringify({ sessions: { bad: { ...VALID_SESSION, messages: [{ role: 1, content: "x", created_at: "c" }] } } }),
      JSON.stringify({ sessions: { bad: { ...VALID_SESSION, messages: [{ role: "user", content: 1, created_at: "c" }] } } }),
      JSON.stringify({ sessions: { bad: { ...VALID_SESSION, messages: [{ role: "user", content: "x", created_at: 1 }] } } }),
    ];
    for (const raw of malformed) {
      globalThis.sessionStorage.setItem(MOCK_CHAT_STORE_KEY, raw);
      const fallbackSeed = vi.fn(emptySeed);
      expect(loadMockChatStore(fallbackSeed).sessions).toEqual({});
      expect(fallbackSeed).toHaveBeenCalledTimes(1);
    }
  });

  it("derives titles and first queries across empty, named, and existing turns", () => {
    saveMockChatTurn({ sessionId: "s1", operationId: "op-1", query: "first question", envelope: envelope(""), seed: emptySeed });
    expect(mockChatMessages("s1", emptySeed)).toHaveLength(2);
    saveMockChatTurn({ sessionId: "s1", operationId: "op-1", query: "first question", envelope: envelope(""), seed: emptySeed });
    expect(mockChatMessages("s1", emptySeed)).toHaveLength(2);
    saveMockChatTurn({ sessionId: "s1", operationId: "op-2", query: "", envelope: envelope("Auto title"), seed: emptySeed });
    const extended = mockChatMessages("s1", emptySeed);
    expect(extended).toHaveLength(3);
    expect(extended[2]?.role).toBe("assistant");
    saveMockChatTurn({ sessionId: "s2", operationId: "op-3", query: "", envelope: envelope("Fresh title"), seed: emptySeed });
    saveMockChatTurn({ sessionId: "s3", operationId: "op-4", query: "named", envelope: envelope("Resolved title"), seed: emptySeed });
    const raw = globalThis.sessionStorage.getItem(MOCK_CHAT_STORE_KEY);
    expect(raw).not.toBeNull();
    const stored = JSON.parse(String(raw)) as {
      sessions: Record<string, { title: string; first_query: string; messages: unknown[] }>;
    };
    expect(stored.sessions.s1).toMatchObject({ title: "first question", first_query: "first question" });
    expect(stored.sessions.s2).toMatchObject({ title: "Fresh title", first_query: "Fresh title" });
    expect(stored.sessions.s3).toMatchObject({ title: "Resolved title", first_query: "named" });
    expect(mockChatMessages("missing", emptySeed)).toEqual([]);
  });
});
