import { describe, expect, it } from "vitest";
import type { ChatUIMessage } from "../../../src/features/chat/use-chat-session";
import type { HistoryEntry } from "../../../src/features/chat/use-conversation-history";
import { mergeConversation } from "../../../src/features/chat/lib/conversation-merge";

function entry(role: "user" | "assistant", content: string, operationId?: string, entryId?: string): HistoryEntry {
  return { role, content, ...(operationId === undefined ? {} : { operationId }), ...(entryId === undefined ? {} : { entryId }) };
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
    expect(rows[0]).toMatchObject({ kind: "history", entry: { content: "選んだ場所のルート" } });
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
    expect(rows[0]).toMatchObject({ kind: "stream", messages: [{ role: "user" }, { role: "assistant" }] });
  });

  it("keeps the saved answer beside an intent-only replay — a bare `{intent}` frame is working, not the answer", () => {
    /* The replay opens EVERY operation with the intent-first skeleton frame;
     * a connection cut right after it must leave the transcript's saved
     * answer on screen next to the working skeleton, never swallow it. */
    const skeleton = { id: "op-model", role: "assistant", parts: [{ type: "data-response", data: { intent: "general_qa" } }] } as unknown as ChatUIMessage;
    const entries = [entry("user", "ルートを組んで", "op-model"), entry("assistant", "模型ルート", "op-model")];
    const rows = mergeConversation(entries, [skeleton]);
    expect(rows.filter((row) => row.kind === "stream")).toHaveLength(1);
    const answers = rows.flatMap((row) => row.kind === "history" && row.entry.role === "assistant" ? [row.entry] : []);
    expect(answers).toHaveLength(1);
    expect(answers[0]?.content).toBe("模型ルート");
  });

  it("hands the answer to the stream once the real payload lands in the same message", () => {
    const full = { id: "op-model", role: "assistant", parts: [{ type: "data-response", data: { intent: "general_qa", success: true, message: "模型ルート" } }] } as unknown as ChatUIMessage;
    const entries = [entry("user", "ルートを組んで", "op-model"), entry("assistant", "模型ルート", "op-model")];
    expect(kinds(mergeConversation(entries, [full]))).toEqual(["history", "stream"]);
  });

});

describe("mergeConversation restore identities", () => {
  it("keeps operation history rows verbatim while no stream covers them", () => {
    const entries = [entry("assistant", "前の回答", "op-old")];
    const rows = mergeConversation(entries, [user("u-new", "質問"), assistant("op-new", "答え")]);
    expect(kinds(rows)).toEqual(["history", "stream"]);
    expect(rows[0]).toMatchObject({ kind: "history", entry: { operationId: "op-old" } });
  });

  it("does not duplicate an operation whose user echo is streamed without its answer", () => {
    const entries = [entry("assistant", "模型ルート", "op-model")];
    const rows = mergeConversation(entries, [assistant("op-model", "模型ルート")]);
    expect(kinds(rows)).toEqual(["stream"]);
  });

  it("keeps the saved question when the restored stream carries no user echo", () => {
    const entries = [entry("user", "Route", "op-model"), entry("assistant", "模型ルート", "op-model")];
    const rows = mergeConversation(entries, [assistant("op-model", "模型ルート")]);
    expect(kinds(rows)).toEqual(["history", "stream"]);
    expect(rows[0]).toMatchObject({ kind: "history", entry: { role: "user", content: "Route" } });
  });

  it("swallows the question only when the stream echoes it", () => {
    const entries = [entry("user", "Route", "op-model"), entry("assistant", "模型ルート", "op-model")];
    const rows = mergeConversation(entries, [user("u-model", "Route"), assistant("op-model", "模型ルート")]);
    expect(kinds(rows)).toEqual(["stream"]);
  });

  it("merges a committed selection into its transcript row by entry identity", () => {
    const entries = [entry("user", "質問", "op-model"), entry("assistant", "答え", "op-model"), entry("assistant", "選んだ場所のルート", undefined, "picked-entry")];
    const rows = mergeConversation(entries, [user("u-1", "質問"), assistant("op-model", "答え"), assistant("picked-entry", "選んだ場所のルート")]);
    expect(kinds(rows)).toEqual(["stream", "stream"]);
    expect(rows[1]).toMatchObject({ kind: "stream", key: "stream-picked-entry" });
  });

  it("keeps two legitimate repeats of the same selection distinct", () => {
    const entries = [entry("assistant", "選んだ場所のルート", undefined, "picked-first"), entry("assistant", "選んだ場所のルート", undefined, "picked-second")];
    const rows = mergeConversation(entries, [assistant("picked-first", "選んだ場所のルート")]);
    expect(kinds(rows)).toEqual(["stream", "history"]);
    expect(rows[1]).toMatchObject({ kind: "history", entry: { entryId: "picked-second" } });
  });

  it("holds one ordered block for assistant objects that share the operation's id", () => {
    /* A reconnect can leave two live objects under one messageId when the
     * partial from a dropped stream is not the tail any more; they are one
     * turn, so they merge into one block once, in first-seen position. */
    const rows = mergeConversation([], [assistant("op-dup", "前半"), user("u-after", "続き"), assistant("op-dup", "後半")]);
    expect(rows.filter((row) => row.kind === "stream")).toHaveLength(1);
    const streamRow = rows[0];
    if (streamRow?.kind !== "stream") throw new Error("the duplicated operation must merge into one stream block");
    expect(streamRow.key).toBe("stream-op-dup");
    expect(streamRow.messages.filter((message: { role: string }) => message.role === "assistant")).toHaveLength(2);
  });
});
