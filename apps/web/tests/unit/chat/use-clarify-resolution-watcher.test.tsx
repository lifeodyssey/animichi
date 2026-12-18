/** @vitest-environment jsdom */
import { renderHook as renderPickHook } from "@testing-library/react";
import { vi } from "vitest";
import { describe, expect, it } from "vitest";
import { useResolveSucceededPicks, selectionSucceededIn } from "../../../src/features/chat/selection/use-clarify-resolution";
import { ChatResponseDataPart } from "@animichi/contract";
import { selectionResult } from "../../../../../packages/agent/src/selection-outcome";
import { selectionStream } from "../../../../../workers/api/src/agent/views/selection-stream";
import type { ClarifyPickTurn } from "../../../src/features/chat/selection/use-clarify-pick";
import type { ChatUIMessage } from "../../../src/features/chat/use-chat-session";

/**
 * The resolution's success half: only the pick's own structured envelope may
 * resolve it — never a transport guess, never a later unrelated turn.
 */

function pickTurn(status: "idle" | "busy" | "failed", clarificationId?: number): ClarifyPickTurn {
  return {
    enabled: true, sendable: status === "idle", status,
    lastPick: clarificationId === undefined ? undefined : { clarificationId, candidateId: "x", label: "x" },
    pick: () => undefined, resend: () => undefined,
  };
}

/** An assistant message whose streamed envelope declares the outcome it names. */
function answerWith(success: boolean): ChatUIMessage {
  return { id: "entry-1", role: "assistant", parts: [{ type: "data-response", data: { intent: "search_nearby", status: success ? "ok" : "error", success } }] };
}

interface ResolutionRun {
  readonly turnStatuses: readonly ("idle" | "busy" | "failed")[];
  readonly clarificationId?: number;
  /** The messages live at each rerender; absent means the turn streamed nothing. */
  readonly answers?: readonly ChatUIMessage[];
}

function drive(run: ResolutionRun): ReturnType<typeof vi.fn> {
  const markResolved = vi.fn();
  const view = renderPickHook(
    ({ turn, messages }: Readonly<{ turn: ClarifyPickTurn; messages: readonly ChatUIMessage[] }>) => {
      useResolveSucceededPicks(turn, messages, markResolved);
    },
    { initialProps: { turn: pickTurn(run.turnStatuses[0] ?? "idle", run.clarificationId), messages: [] as readonly ChatUIMessage[] } },
  );
  for (const status of run.turnStatuses.slice(1)) {
    view.rerender({ turn: pickTurn(status, run.clarificationId), messages: status === "idle" ? (run.answers ?? []) : [] });
  }
  return markResolved;
}

/** One SSE success frame as the contract-validated part it names: the parse
 * is unknown-first and schema-verified exactly the way the SDK's own data-part
 * boundary validates it before any store write. */
function successPartOf(line: string): ChatUIMessage["parts"][number] {
  const frame: unknown = JSON.parse(line.slice("data: ".length));
  if (typeof frame !== "object" || frame === null || !("data" in frame)) throw new Error("the selection stream carried a malformed frame");
  return { type: "data-response", data: ChatResponseDataPart.parse(Reflect.get(frame, "data")) };
}

/* The REAL serialization boundary: `selectionResult` computes `success`
 * exactly as `pilgrimage-projection.ts` consumes it, `selectionStream`
 * renders it into the bytes the endpoint answers, and the scan must agree —
 * a client-side copy of the rule would drift silently otherwise. */
async function selectionFrame(outcome: Parameters<typeof selectionResult>[1]): Promise<ChatUIMessage> {
  const request = { of: "candidates" as const, candidateIds: ["station"], clarificationId: 27, locale: "en" };
  const bytes = await selectionStream("entry-pick", selectionResult(request, outcome), "s-1").text();
  return {
    id: "entry-pick", role: "assistant",
    parts: bytes.split("\n").filter((line) => line.includes('"success"')).map((line) => successPartOf(line)),
  };
}


describe("the success watcher", () => {
  it("resolves a pick whose own answer declares success", () => {
    const markResolved = drive({ turnStatuses: ["busy", "idle"], clarificationId: 27, answers: [answerWith(true)] });
    expect(markResolved).toHaveBeenCalledTimes(1);
    expect(markResolved).toHaveBeenCalledWith(27);
  });

  it("resolves a search_nearby/empty answer: the shared success semantics name it successful", () => {
    const empty: ChatUIMessage = { id: "entry-1", role: "assistant", parts: [{ type: "data-response", data: { intent: "search_nearby", status: "empty", success: true } }] };
    const markResolved = drive({ turnStatuses: ["busy", "idle"], clarificationId: 27, answers: [empty] });
    expect(markResolved).toHaveBeenCalledTimes(1);
  });

  it("never resolves a business failure: HTTP 200 whose envelope declares success false", () => {
    const markResolved = drive({ turnStatuses: ["busy", "idle"], clarificationId: 27, answers: [answerWith(false)] });
    expect(markResolved).not.toHaveBeenCalled();
  });

  it("never resolves a transport failure — not even when the plain question after it answers with a success envelope", () => {
    /* The r6 trap exactly: the pick 409s, the visitor asks a plain question,
     * the pick status resets failed → idle as that turn goes active, and the
     * question's own successful answer must never close the still-open id. */
    const markResolved = drive({ turnStatuses: ["busy", "failed", "idle"], clarificationId: 27, answers: [answerWith(true)] });
    expect(markResolved).not.toHaveBeenCalled();
  });

  it("resolves a retried failed pick exactly once when the retry's own answer succeeds", () => {
    /* The retry fires the pick again, so a NEW busy window opens whose own
     * success envelope may resolve — the earlier failure disqualifies nothing. */
    const markResolved = drive({ turnStatuses: ["busy", "failed", "busy", "idle"], clarificationId: 27, answers: [answerWith(true)] });
    expect(markResolved).toHaveBeenCalledTimes(1);
    expect(markResolved).toHaveBeenCalledWith(27);
  });

  it("never resolves an idle turn that was never busy — no pick happened", () => {
    expect(drive({ turnStatuses: ["idle", "idle"], clarificationId: 27, answers: [answerWith(true)] })).not.toHaveBeenCalled();
  });

  it("never resolves when the turn carries no pick identity", () => {
    expect(drive({ turnStatuses: ["busy", "idle"], answers: [answerWith(true)] })).not.toHaveBeenCalled();
  });

  it("binds the scan to the server's own success semantics: search_nearby/empty resolves, plan_multi/empty does not", async () => {
    expect(selectionSucceededIn([await selectionFrame({ step: "search_nearby", status: "empty", clarificationId: 27 })], 0)).toBe(true);
    expect(selectionSucceededIn([await selectionFrame({ step: "plan_multi", status: "empty", clarificationId: 27, omitted: ["x"] })], 0)).toBe(false);
    expect(selectionSucceededIn([await selectionFrame({ step: "search_nearby", status: "error", clarificationId: 27 })], 0)).toBe(false);
  });

  it("never resolves on a success envelope that predates the pick itself", () => {
    /* The window opens as the turn goes busy: an older turn's successful
     * answer — a previous question's, or a stale replay's — judges nothing. */
    const markResolved = vi.fn();
    const stale = [answerWith(true)];
    const view = renderPickHook(
      ({ turn, messages }: Readonly<{ turn: ClarifyPickTurn; messages: readonly ChatUIMessage[] }>) => {
        useResolveSucceededPicks(turn, messages, markResolved);
      },
      { initialProps: { turn: pickTurn("idle", 27), messages: stale } },
    );
    view.rerender({ turn: pickTurn("busy", 27), messages: stale });
    view.rerender({ turn: pickTurn("idle", 27), messages: stale });
    expect(markResolved).not.toHaveBeenCalled();
  });
});
