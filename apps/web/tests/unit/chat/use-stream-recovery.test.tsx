/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useStreamRecovery } from "../../../src/features/chat/use-stream-recovery";
import type { RecoverableChat, RetrySources } from "../../../src/features/chat/use-stream-recovery";
import { clearAuthToken } from "../../../src/lib/auth/auth-session";

// SUT: which of the three things a retry does, and that it does one at a time.

vi.mock(import("../../../src/lib/auth/auth-session"), { spy: true });

const LOST = new TypeError("network error"), TIMED_OUT = new Error("deadline_exceeded");
const unanswered = { body: undefined, operationId: undefined };
const taken = { body: undefined, operationId: "op-1" };

type Facts = Partial<Pick<RecoverableChat, "error" | "lastErrorCode" | "lastHttpStatus" | "postedTurn">>;

function chatFixture(facts: Facts = {}) {
  const done = () => vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const sends = { resend: done(), resendAnew: vi.fn<RecoverableChat["resendAnew"]>().mockResolvedValue(undefined), resumeStream: vi.fn<RecoverableChat["resumeStream"]>().mockResolvedValue(undefined) };
  return { error: LOST, lastErrorCode: () => undefined, lastHttpStatus: () => 200, postedTurn: () => taken, clearError: vi.fn(), ...facts, ...sends };
}

function recoveryOf(chat: RecoverableChat, sources?: RetrySources) {
  return renderHook(() => useStreamRecovery(chat, sources)).result;
}

describe("a retry", () => {
  it.each<[string, Facts, "resend" | "resendAnew" | "resumeStream"]>([
    ["sends again a question with no operation yet", { postedTurn: () => unanswered }, "resend"],
    ["reads a question an operation has taken", {}, "resumeStream"],
    ["reads a conversation this page has posted nothing to", { postedTurn: () => undefined }, "resumeStream"],
    ["asks anew a question the host has ended", { error: TIMED_OUT }, "resendAnew"],
    ["asks anew a question whose key the host has voided", { postedTurn: () => unanswered, lastHttpStatus: () => 403, lastErrorCode: () => "operation_refused" }, "resendAnew"],
    ["sends again a refused question, whatever the refusal says", { postedTurn: () => unanswered, lastHttpStatus: () => 500, error: TIMED_OUT }, "resend"],
    ["reads a turn only the browser's own clock gave up on", { error: undefined }, "resumeStream"],
  ])("%s", async (_name, facts, expected) => {
    const chat = chatFixture(facts), recovery = recoveryOf(chat);
    act(() => { recovery.current.recover(); });
    await waitFor(() => { expect(recovery.current.recovering).toBe(false); });
    const called = (["resend", "resendAnew", "resumeStream"] as const).filter((name) => chat[name].mock.calls.length > 0);
    expect(called).toEqual([expected]);
    expect(chat.clearError).toHaveBeenCalledTimes(1);
  });

  it("reads an ended turn whose question is nowhere to be found", async () => {
    const chat = chatFixture({ error: TIMED_OUT });
    chat.resendAnew.mockReturnValue(undefined);
    const recovery = recoveryOf(chat);
    act(() => { recovery.current.recover(); });
    await waitFor(() => { expect(chat.resumeStream).toHaveBeenCalledWith({ metadata: { latest: false } }); });
  });

  it("hands a reloaded page's saved question on", async () => {
    const chat = chatFixture({ error: TIMED_OUT }), recovery = recoveryOf(chat, { saved: "ユーフォ" });
    act(() => { recovery.current.recover(); });
    await waitFor(() => { expect(chat.resendAnew).toHaveBeenCalledWith("ユーフォ"); });
  });

});

describe("one retry at a time", () => {
  it("is ignored until the one before it has settled", async () => {
    let finish: () => void = () => undefined;
    const running = new Promise<void>((resolve) => { finish = resolve; });
    const chat = chatFixture();
    chat.resumeStream.mockReturnValue(running);
    const recovery = recoveryOf(chat);
    act(() => { recovery.current.recover(); recovery.current.recover(); });
    expect(recovery.current.recovering).toBe(true);
    await act(async () => { finish(); await running; });
    expect(recovery.current.recovering).toBe(false);
    expect(chat.resumeStream).toHaveBeenCalledTimes(1);
  });

  it("can be tried again after it fails", async () => {
    const chat = chatFixture();
    chat.resumeStream.mockRejectedValue(new Error("network unavailable"));
    const recovery = recoveryOf(chat);
    act(() => { recovery.current.recover(); });
    await waitFor(() => { expect(recovery.current.recovering).toBe(false); });
    act(() => { recovery.current.recover(); });
    expect(chat.resumeStream).toHaveBeenCalledTimes(2);
  });
});

it("signing in again refreshes the token before the question is sent again", async () => {
  const chat = chatFixture({ postedTurn: () => unanswered, lastHttpStatus: () => 401 }), recovery = recoveryOf(chat);
  act(() => { recovery.current.recoverExpired(); });
  await waitFor(() => { expect(chat.resend).toHaveBeenCalledTimes(1); });
  expect(vi.mocked(clearAuthToken).mock.invocationCallOrder[0]).toBeLessThan(chat.resend.mock.invocationCallOrder[0] ?? 0);
  expect(chat.resumeStream).not.toHaveBeenCalled();
});

describe("a failed typed selection", () => {
  it("retains its own idempotent resend action", () => {
    const chat = chatFixture(), resend = vi.fn(), recovery = recoveryOf(chat, { failedPick: { failed: true, resend } });
    act(() => { recovery.current.recover(); });
    expect(resend).toHaveBeenCalledTimes(1);
    expect(chat.resumeStream).not.toHaveBeenCalled();
    expect(chat.resend).not.toHaveBeenCalled();
  });

  it("conflict recovery discovers current native state rather than resending a stale pick", async () => {
    const chat = chatFixture(), resend = vi.fn(), recovery = recoveryOf(chat, { failedPick: { failed: true, resend } });
    act(() => { recovery.current.recoverLatest(); });
    await waitFor(() => { expect(chat.resumeStream).toHaveBeenCalledWith({ metadata: { latest: true } }); });
    expect(resend).not.toHaveBeenCalled();
  });
});
