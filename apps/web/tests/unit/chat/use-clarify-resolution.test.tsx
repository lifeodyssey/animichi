/** @vitest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderHook as renderPickHook } from "@testing-library/react";
import { vi } from "vitest";
import { describe, expect, it } from "vitest";
import { useClarifyResolution, useResolveSucceededPicks, selectionSucceededIn } from "../../../src/features/chat/selection/use-clarify-resolution";
import { ChatResponseDataPart } from "@animichi/contract";
import { selectionResult } from "../../../../../packages/agent/src/selection-outcome";
import { selectionStream } from "../../../../../workers/api/src/agent/views/selection-stream";
import type { ClarifyPickTurn } from "../../../src/features/chat/selection/use-clarify-pick";
import type { HistoryPage } from "../../../src/features/chat/use-conversation-history";
import type { ChatUIMessage } from "../../../src/features/chat/use-chat-session";

/**
 * The resolution's two halves, each tied to the truth it reads: the verdict
 * cache write (only a verdict naming the resolved id closes) and the
 * success binding (only the pick's own structured envelope may resolve it —
 * never a transport guess, never a later unrelated turn).
 */

function historyPage(pendingClarificationId: number | null): HistoryPage {
  return { entries: [], revision: 1, run: null, pendingClarificationId };
}

function wrapperOf(client: QueryClient) {
  return function wrapper({ children }: Readonly<{ children: ReactNode }>) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function freshClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function mountResolution(client: QueryClient, sessionId: string | undefined) {
  return renderHook(() => useClarifyResolution("http://x", sessionId), { wrapper: wrapperOf(client) });
}

async function resolveAndAwait(view: ReturnType<typeof mountResolution>, id: number): Promise<void> {
  view.result.current.markResolved(id);
  await waitFor(() => { expect(view.result.current.resolvedIds.has(id)).toBe(true); });
}

function seed(client: QueryClient, sessionId: string, pending: number | null) {
  client.setQueryData(["chat", "history", "http://x", sessionId], historyPage(pending));
}

function cached(client: QueryClient, sessionId: string): number | null | undefined {
  return client.getQueryData<HistoryPage>(["chat", "history", "http://x", sessionId])?.pendingClarificationId;
}

describe("the resolution's verdict write", () => {
  it("closes the cache entry whose verdict names the resolved id", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, "s-1", 27);
    const view = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    expect(view.result.current.resolvedIds.has(27)).toBe(false);
    view.result.current.markResolved(27);
    await waitFor(() => { expect(view.result.current.resolvedIds.has(27)).toBe(true); });
    expect(cached(client, "s-1")).toBeNull();
  });

  it("never clears a newer open clarification the pick says nothing about", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, "s-1", 41);
    const view = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    view.result.current.markResolved(27);
    await waitFor(() => { expect(view.result.current.resolvedIds.has(27)).toBe(true); });
    expect(cached(client, "s-1")).toBe(41);
  });

  it("keeps the resolution for a hook instance mounted after it — the remount window", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    first.result.current.markResolved(27);
    await waitFor(() => { expect(first.result.current.resolvedIds.has(27)).toBe(true); });
    first.unmount();
    const remounted = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    expect(remounted.result.current.resolvedIds.has(27)).toBe(true);
  });

  it("shares a resolution across two hook instances of one session and client", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    const second = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    first.result.current.markResolved(27);
    await waitFor(() => { expect(second.result.current.resolvedIds.has(27)).toBe(true); });
  });
});

describe("the registry's (client, session) partition", () => {
  it("never leaks a resolution when the same instance is re-pointed at another session", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderPickHook(
      ({ sessionId }: Readonly<{ sessionId: string }>) => useClarifyResolution("http://x", sessionId),
      { initialProps: { sessionId: "s-1" }, wrapper: wrapperOf(client) },
    );
    view.result.current.markResolved(27);
    await waitFor(() => { expect(view.result.current.resolvedIds.has(27)).toBe(true); });
    view.rerender({ sessionId: "s-2" });
    expect(view.result.current.resolvedIds.has(27)).toBe(false);
  });

  it("never leaks a resolution when the same instance is re-mounted under another QueryClient", async () => {
    const clients = { first: freshClient(), second: freshClient() };
    let clientKey: "first" | "second" = "first";
    function SwapWrapper({ children }: Readonly<{ children: ReactNode }>) {
      return <QueryClientProvider client={clients[clientKey]}>{children}</QueryClientProvider>;
    }
    const view = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: SwapWrapper });
    await resolveAndAwait({ result: view.result, unmount: view.unmount } as never, 27);
    clientKey = "second";
    view.rerender();
    expect(view.result.current.resolvedIds.has(27)).toBe(false);
  });

  it("never leaks across sessions or clients on fresh mounts either", async () => {
    const client = freshClient(), other = freshClient();
    const first = mountResolution(client, "s-1");
    await resolveAndAwait(first, 27);
    const otherSession = mountResolution(client, "s-2");
    const otherClient = mountResolution(other, "s-1");
    expect(otherSession.result.current.resolvedIds.has(27)).toBe(false);
    expect(otherClient.result.current.resolvedIds.has(27)).toBe(false);
  });

  it("a sessionless page records nothing: there is no session the id could close in", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderHook(() => useClarifyResolution("http://x", undefined), { wrapper: wrapperOf(client) });
    view.result.current.markResolved(27);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(view.result.current.resolvedIds.size).toBe(0);
  });

  it("records a repeated resolution of the same id exactly once", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    view.result.current.markResolved(27);
    await waitFor(() => { expect(view.result.current.resolvedIds.has(27)).toBe(true); });
    view.result.current.markResolved(27);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(view.result.current.resolvedIds.size).toBe(1);
  });
});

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
