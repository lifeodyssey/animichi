/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { candidatePickBody } from "../../../src/features/chat/selection/candidate-pick";
import { useClarifyPick, useClarifyPickState } from "../../../src/features/chat/selection/use-clarify-pick";
import type { ChatSession } from "../../../src/features/chat/use-chat-session";

const PICK = { candidateId: "115908", label: "凉宫春日的忧郁(涼宮ハルヒの憂鬱)", clarificationId: 4 };

describe("candidatePickBody", () => {
  it("wires the id and pending revision into the contract shape", () => {
    expect(candidatePickBody(PICK)).toEqual({ selected_candidate_ids: ["115908"], clarification_id: 4 });
  });

  it("sends an explicit null when no clarification revision is pending", () => {
    expect(candidatePickBody({ ...PICK, clarificationId: undefined })).toEqual({
      selected_candidate_ids: ["115908"],
      clarification_id: null,
    });
  });
});

type ChatStub = Readonly<{
  sendCandidatePick: ReturnType<typeof vi.fn>;
  resendCandidatePick: ReturnType<typeof vi.fn>;
  status: string;
  error: Error | undefined;
  messages: readonly unknown[];
}>;

/** The assistant answer a settled selection leaves behind: its final envelope
 * declares success exactly the way the server's own outcome semantics compute it. */
function successAnswer() {
  return { id: "entry-1", role: "assistant", parts: [{ type: "data-response", data: { intent: "search_nearby", status: "ok", success: true } }] };
}

/** An envelope that streamed fine but declares the SELECTION itself failed:
 * the business outcome the transport can never see. */
function failureAnswer() {
  return { id: "entry-1", role: "assistant", parts: [{ type: "data-response", data: { intent: "search_nearby", status: "error", success: false } }] };
}

function chatStub(status: string, error?: Error, messages: readonly unknown[] = []): ChatStub {
  return { sendCandidatePick: vi.fn(), resendCandidatePick: vi.fn(), status, error, messages };
}

function renderPickTurn(initial: ChatStub) {
  return renderHook(({ chat }: { chat: ChatStub }) => useClarifyPickState(chat as unknown as ChatSession), {
    initialProps: { chat: initial },
  });
}

describe("useClarifyPickState", () => {
  it("fires the structured pick and settles back to idle when the answer declares success", () => {
    const chat = chatStub("ready");
    const { result, rerender } = renderPickTurn(chat);
    act(() => { result.current.pick(PICK); });
    expect(chat.sendCandidatePick).toHaveBeenCalledExactlyOnceWith(PICK);
    expect(result.current.status).toBe("busy");
    rerender({ chat: { ...chat, status: "streaming" } });
    rerender({ chat: { ...chat, status: "ready", messages: [successAnswer()] } });
    expect(result.current.status).toBe("idle");
    expect(result.current.lastPick).toEqual(PICK);
  });

  it("reports failed when the transport succeeded but the envelope declares failure", () => {
    const chat = chatStub("ready");
    const { result, rerender } = renderPickTurn(chat);
    act(() => { result.current.pick(PICK); });
    rerender({ chat: { ...chat, status: "streaming" } });
    rerender({ chat: { ...chat, status: "ready", messages: [failureAnswer()] } });
    expect(result.current.status).toBe("failed");
  });

  it("reports failed on a settled error so the card can re-arm", () => {
    const chat = chatStub("ready");
    const { result, rerender } = renderPickTurn(chat);
    act(() => { result.current.pick(PICK); });
    rerender({ chat: { ...chat, status: "submitted" } });
    rerender({ chat: { ...chat, status: "error", error: new Error("409") } });
    expect(result.current.status).toBe("failed");
  });

  it("refuses to pick while another turn is in flight (shared status gate)", () => {
    const chat = chatStub("streaming");
    const { result } = renderPickTurn(chat);
    expect(result.current.sendable).toBe(false);
    act(() => { result.current.pick(PICK); });
    expect(chat.sendCandidatePick).not.toHaveBeenCalled();
    expect(result.current.status).toBe("idle");
  });

  it("keeps pick and provider value identity stable across unrelated chat object recreations", () => {
    const chat = chatStub("streaming");
    const { result, rerender } = renderPickTurn(chat);
    const firstTurn = result.current;
    rerender({ chat: { ...chat, messages: [{ id: "m-1", role: "assistant", parts: [] }] } });
    expect(result.current).toBe(firstTurn);
    expect(result.current.pick).toBe(firstTurn.pick);
  });
});

describe("useClarifyPickState resend", () => {
  it("resends the last failed pick through the same-key resend channel", () => {
    const chat = chatStub("ready");
    const { result, rerender } = renderPickTurn(chat);
    act(() => { result.current.pick(PICK); });
    rerender({ chat: { ...chat, status: "submitted" } });
    rerender({ chat: { ...chat, status: "error", error: new Error("409") } });
    act(() => { result.current.resend(); });
    expect(chat.resendCandidatePick).toHaveBeenCalledExactlyOnceWith(PICK);
    expect(result.current.status).toBe("busy");
  });

  it("refuses to resend while another turn is in flight", () => {
    const chat = chatStub("ready");
    const { result, rerender } = renderPickTurn(chat);
    act(() => { result.current.pick(PICK); });
    rerender({ chat: { ...chat, status: "streaming" } });
    act(() => { result.current.resend(); });
    expect(chat.resendCandidatePick).not.toHaveBeenCalled();
  });

  it("resend without a stored pick is inert", () => {
    const chat = chatStub("ready");
    const { result } = renderPickTurn(chat);
    act(() => { result.current.resend(); });
    expect(chat.resendCandidatePick).not.toHaveBeenCalled();
    expect(result.current.status).toBe("idle");
  });
});

describe("useClarifyPick outside a provider", () => {
  it("degrades to the disabled channel whose actions are inert", () => {
    const { result } = renderHook(() => useClarifyPick());
    expect(result.current.enabled).toBe(false);
    expect(result.current.sendable).toBe(true);
    act(() => { result.current.pick(PICK); });
    act(() => { result.current.resend(); });
    expect(result.current.status).toBe("idle");
    expect(result.current.lastPick).toBeUndefined();
  });
});
