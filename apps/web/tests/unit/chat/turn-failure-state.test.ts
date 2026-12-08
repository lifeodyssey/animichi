import { describe, expect, it, vi } from "vitest";
import { USER_BUDGET_EXHAUSTED_CODE, USER_QUOTA_EXHAUSTED_CODE } from "@animichi/contract";
import { BYOK_CREDENTIAL_REJECTED_CODE, TURNSTILE_REQUIRED_CODE } from "../../../src/features/chat/lib/error-classifier";
import { UNLOCKED } from "../../../src/features/chat/quota-lock";
import { maskRecomputeFailure, quotaLockOf, turnFailureState } from "../../../src/features/chat/use-turn-failure";
import type { FailingTurn } from "../../../src/features/chat/use-turn-failure";
import type { TurnFailureView } from "../../../src/features/chat/components/ErrorStates/TurnFailure";
import type { RecomputeTurn } from "../../../src/features/chat/selection/use-recompute-turn";
import type { ChatErrorState } from "../../../src/features/chat/lib/error-classifier";

/**
 * Classification-level guards for the two suppressions that decide whether an
 * inline failure strip appears at all.
 *
 * The challenged branch (#463 / issue #447 P1-3) had no test: deleting it left
 * the whole suite green, so nothing proved a challenged turn stays silent.
 * Found while hand-merging #282 onto #463 — exactly the branch a rebase could
 * have dropped unnoticed.
 */
function settledTurn(code: string | undefined, status = 403): FailingTurn {
  return {
    status: "ready",
    error: new Error("rejected"),
    lastErrorCode: () => code,
    lastHttpStatus: () => status,
  };
}

const failedRecompute: RecomputeTurn = { status: "failed", lastSentIds: undefined, fire: vi.fn() };

function failureView(state: ChatErrorState): TurnFailureView {
  return { state, onRetry: vi.fn(), onExpiredResume: vi.fn(), recovering: false };
}

describe("Turnstile suppression (#447 P1-3)", () => {
  it("stays silent when a widget is on the page to offer the recovery", () => {
    expect(turnFailureState(settledTurn(TURNSTILE_REQUIRED_CODE), false, true)).toBeUndefined();
  });

  it("still renders the honest-generic retry when no widget can be rendered", () => {
    // A misconfigured build rejects every turn with nothing to click; silence
    // there would look like the chat dying rather than a recoverable failure.
    // D18 (not D4): the connection worked, so the disconnect copy would lie.
    expect(turnFailureState(settledTurn(TURNSTILE_REQUIRED_CODE), false, false)).toBe("D18");
  });

  it("suppresses only the challenge code, never an unrelated rejection", () => {
    expect(turnFailureState(settledTurn("anon_quota_exhausted"), false, true)).toBe("D12");
    expect(turnFailureState(settledTurn(undefined, 401), false, true)).toBe("D8");
  });
});

describe("turnFailureState's other gates", () => {
  it("reports nothing while the turn is still in flight", () => {
    const active = { ...settledTurn(undefined), status: "streaming" } as const;
    expect(turnFailureState(active, false, false)).toBeUndefined();
  });

  it("lets the watchdog win over classification", () => {
    expect(turnFailureState(settledTurn(undefined), true, false)).toBe("D5");
  });

  it("reports nothing for a turn that never failed", () => {
    const clean = { ...settledTurn(undefined), error: undefined };
    expect(turnFailureState(clean, false, false)).toBeUndefined();
  });
});

describe("a turn that ends with the deadline's reason", () => {
  const ended = (code: string | undefined, status: number): FailingTurn => ({ ...settledTurn(code, status), error: new Error("deadline_exceeded") });

  it("is a timeout once the stream was open", () => {
    expect(turnFailureState(ended(undefined, 200), false, false)).toBe("D5");
  });

  it.each([
    [BYOK_CREDENTIAL_REJECTED_CODE, "D14"],
    [USER_QUOTA_EXHAUSTED_CODE, "D19"],
    [USER_BUDGET_EXHAUSTED_CODE, "D20"],
  ] as const)("never replaces the refusal %s", (code, state) => {
    expect(turnFailureState(ended(code, 403), false, false)).toBe(state);
  });
});

describe("the signed-in daily limits", () => {
  it("maps the signed-in quota code onto D19", () => {
    expect(turnFailureState(settledTurn(USER_QUOTA_EXHAUSTED_CODE), false, false)).toBe("D19");
  });

  it("maps the shared signed-in cost breaker onto D20", () => {
    expect(turnFailureState(settledTurn(USER_BUDGET_EXHAUSTED_CODE), false, false)).toBe("D20");
  });

  it("never locks the composer — the settings deep-link must stay reachable even on a misrouted body", () => {
    // A user-limit refusal is a per-turn refusal, not a page state: signing in is
    // already done, and a composer lock would also trap a user whose next move
    // is to enable their own key. Only the guest's D12 locks (use-turn-failure.ts).
    const chat = { lastQuotaResetsAt: () => "2026-07-30T00:00:00Z" } as Parameters<typeof quotaLockOf>[0];
    expect(quotaLockOf(chat, "D19", "anonymous")).toBe(UNLOCKED);
    expect(quotaLockOf(chat, "D20", "anonymous")).toBe(UNLOCKED);
    expect(quotaLockOf(chat, "D19", "authenticated")).toBe(UNLOCKED);
  });
});

describe("maskRecomputeFailure", () => {
  it("surfaces D12 after a failed recompute", () => {
    const failure = failureView("D12");
    expect(maskRecomputeFailure(failedRecompute, failure)).toBe(failure);
  });

  it("surfaces D13 after a failed recompute", () => {
    const failure = failureView("D13");
    expect(maskRecomputeFailure(failedRecompute, failure)).toBe(failure);
  });

  it("surfaces D14 after a failed recompute", () => {
    const failure = failureView("D14");
    expect(maskRecomputeFailure(failedRecompute, failure)).toBe(failure);
  });

  it("surfaces the signed-in limits after a failed recompute — a refused regenerate is the same refusal", () => {
    const quota = failureView("D19"), budget = failureView("D20");
    expect(maskRecomputeFailure(failedRecompute, quota)).toBe(quota);
    expect(maskRecomputeFailure(failedRecompute, budget)).toBe(budget);
  });

  it("masks a retryable failure after a failed recompute", () => {
    expect(maskRecomputeFailure(failedRecompute, failureView("D4"))).toBeUndefined();
  });
});
