/** @vitest-environment jsdom */
import type { ChatStatus } from "ai";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatSession, ChatUIMessage } from "../../../src/features/chat/use-chat-session";
import { useRunningRestoreRefetch, useStreamVerdictRefresh } from "../../../src/features/chat/use-chat-verdict-sync";
import type { ConversationHistory } from "../../../src/features/chat/use-conversation-history";

interface StubControl {
  ended: Set<string>;
  operationId: string | undefined;
  streamEnded: ReturnType<typeof vi.fn<(id: string) => boolean>>;
  operationIdOf: ReturnType<typeof vi.fn<() => string | undefined>>;
  isOwnOperation: ReturnType<typeof vi.fn<(id: string) => boolean>>;
  postedTurn: ReturnType<typeof vi.fn<() => undefined>>;
}

function makeControl(operationId: string): StubControl {
  const ended = new Set<string>();
  return {
    ended,
    operationId,
    streamEnded: vi.fn((id: string) => ended.has(id)),
    operationIdOf: vi.fn(() => operationId),
    isOwnOperation: vi.fn(() => false),
    postedTurn: vi.fn(() => undefined),
  };
}

function chatView(control: StubControl, status: ChatStatus, streamEndCount: number, messages: readonly ChatUIMessage[] = []): ChatSession {
  return {
    status,
    streamEndCount,
    messages,
    streamEnded: control.streamEnded,
    operationIdOf: control.operationIdOf,
    isOwnOperation: control.isOwnOperation,
    postedTurn: control.postedTurn,
  } as unknown as ChatSession;
}

function historyView(retry: ReturnType<typeof vi.fn>, runStatus: "running" | "completed" = "running"): ConversationHistory {
  return {
    status: "success",
    isRefetching: false,
    revision: 1,
    run: { run_id: "op-1", status: runStatus },
    entries: [],
    pendingClarificationId: null,
    retry,
  } as unknown as ConversationHistory;
}

describe("useRunningRestoreRefetch", () => {
  it("ignores intermediate chunk renders and fires once when streamEndCount advances after streamEnded", () => {
    const control = makeControl("op-1");
    const retry = vi.fn();
    const history = historyView(retry, "running");
    const view = renderHook(({ chat }) => { useRunningRestoreRefetch(chat, history); }, {
      initialProps: { chat: chatView(control, "streaming", 0) },
    });
    expect(control.streamEnded).toHaveBeenCalledTimes(1);
    view.rerender({ chat: chatView(control, "streaming", 0, [{ id: "m-1", role: "assistant", parts: [] }]) });
    view.rerender({ chat: chatView(control, "streaming", 0, [{ id: "m-1", role: "assistant", parts: [{ type: "text", text: "a" }] }]) });
    expect(control.streamEnded).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    control.ended.add("op-1");
    view.rerender({ chat: chatView(control, "ready", 1) });
    expect(retry).toHaveBeenCalledTimes(1);
    view.rerender({ chat: chatView(control, "ready", 2) });
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe("useStreamVerdictRefresh", () => {
  it("does not re-run on intermediate streaming chunks and fires once after flush and settle", () => {
    const control = makeControl("op-2");
    const retry = vi.fn();
    const history = historyView(retry, "completed");
    const view = renderHook(({ chat }) => { useStreamVerdictRefresh(chat, history); }, {
      initialProps: { chat: chatView(control, "streaming", 0) },
    });
    expect(control.operationIdOf).not.toHaveBeenCalled();
    view.rerender({ chat: chatView(control, "streaming", 0, [{ id: "op-2", role: "assistant", parts: [{ type: "text", text: "chunk 1" }] }]) });
    view.rerender({ chat: chatView(control, "streaming", 0, [{ id: "op-2", role: "assistant", parts: [{ type: "text", text: "chunk 2" }] }]) });
    expect(control.operationIdOf).not.toHaveBeenCalled();
    expect(retry).not.toHaveBeenCalled();
    control.ended.add("op-2");
    view.rerender({ chat: chatView(control, "ready", 1) });
    expect(retry).toHaveBeenCalledTimes(1);
    view.rerender({ chat: chatView(control, "ready", 2) });
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
