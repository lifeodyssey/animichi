import { describe, expect, it } from "vitest";
import type { ChatUIMessage } from "../../../src/features/chat/use-chat-session";
import type { HistoryEntry } from "../../../src/features/chat/use-conversation-history";
import { mergeConversation } from "../../../src/features/chat/lib/conversation-merge";

function entry(role: "user" | "assistant", content: string, operationId?: string): HistoryEntry {
  return operationId === undefined ? { role, content } : { role, content, operationId };
}

function user(id: string, text: string): ChatUIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

function assistant(id: string, text: string): ChatUIMessage {
  return { id, role: "assistant", parts: [{ type: "text", text }] };
}

function kinds(rows: readonly { readonly kind: string; readonly key: string }[]): string[] {
  return rows.map((row) => row.kind);
}

describe("mergeConversation", () => {
  it("keeps a deterministic selection ahead of the restored operation in commit order", () => {
    const entries = [entry("assistant", "選んだ場所のルート"), entry("user", "ルートを組んで", "op-model"), entry("assistant", "模型ルート", "op-model")];
    const rows = mergeConversation(entries, [user("u-model", "ルートを組んで"), assistant("op-model", "模型ルート")]);
    expect(kinds(rows)).toEqual(["history", "stream"]);
    expect(rows[0]?.kind === "history" ? rows[0].entry.content : "").toBe("選んだ場所のルート");
  });

  it("inserts the stream block once even when the transcript carries user and assistant rows", () => {
    const entries = [entry("user", "ルートを組んで", "op-model"), entry("assistant", "模型ルート", "op-model")];
    const rows = mergeConversation(entries, [user("u-model", "ルートを組んで"), assistant("op-model", "模型ルート")]);
    expect(kinds(rows)).toEqual(["stream"]);
  });

  it("keeps the model answer before the selection when that is how the session was committed", () => {
    const entries = [entry("user", "ルートを組んで", "op-model"), entry("assistant", "模型ルート", "op-model"), entry("assistant", "選んだ場所のルート")];
    const rows = mergeConversation(entries, [user("u-model", "ルートを組んで"), assistant("op-model", "模型ルート")]);
    expect(kinds(rows)).toEqual(["stream", "history"]);
  });

  it("carries the user echo of a turn into the same stream block as its answer", () => {
    const rows = mergeConversation([], [user("u-1", "質問"), assistant("op-1", "答え")]);
    const block = rows[0];
    expect(block?.kind).toBe("stream");
    expect(block?.kind === "stream" ? block.messages.map((message) => message.role) : []).toEqual(["user", "assistant"]);
  });

  it("keeps operation history rows verbatim while no stream covers them", () => {
    const entries = [entry("assistant", "前の回答", "op-old")];
    const rows = mergeConversation(entries, [user("u-new", "質問"), assistant("op-new", "答え")]);
    expect(kinds(rows)).toEqual(["history", "stream"]);
    expect(rows[0]?.kind === "history" ? rows[0].entry.operationId : "").toBe("op-old");
  });

  it("does not duplicate an operation whose user echo is streamed without its answer", () => {
    const entries = [entry("assistant", "模型ルート", "op-model")];
    const rows = mergeConversation(entries, [assistant("op-model", "模型ルート")]);
    expect(kinds(rows)).toEqual(["stream"]);
  });
});
