/**
 * @vitest-environment jsdom
 *
 * SUT: the reload hydration of `AgentBridgeHost` — the persisted native
 * transcript restored on mount. The contracts: a resumed session renders
 * its past bubbles ahead of everything live without firing a single chat
 * turn, the handoff entry never hydrates (its conversation starts with
 * the handoff question), and live turns append after the restored rows
 * in exact chronological order.
 */

import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import type { ConversationHistorySnapshot, SessionStreamTransport } from "../../../src/platform/ports";
import type { MemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { firstOf, flush, renderHost } from "./host-harness";

afterEach(cleanup);

const HISTORY: ConversationHistorySnapshot = {
  messages: [
    { id: "h-1", role: "user", text: "宇治の聖地を教えて" },
    { id: "h-2", role: "assistant", text: "宇治はユーフォの舞台です" },
  ],
};

function transcriptText(): string {
  return screen.getByRole("log").textContent;
}

function composer(): HTMLTextAreaElement {
  return firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" })) as HTMLTextAreaElement;
}

function withHistory(messages: ConversationHistorySnapshot | undefined) {
  const read = vi.fn(() => Promise.resolve(messages ?? { messages: [] }));
  return { readConversationHistory: read, read };
}

describe("the reload hydration", () => {
  it("restores the persisted transcript on mount with zero sends", async () => {
    const { readConversationHistory, read } = withHistory(HISTORY);
    const { workbench } = renderHost({ unseeded: true, gatewayExtra: { readConversationHistory } });
    await flush();
    await flush();
    const transcript = transcriptText();
    expect(transcript).toContain("宇治の聖地を教えて");
    expect(transcript).toContain("宇治はユーフォの舞台です");
    expect(transcript.indexOf("宇治の聖地を教えて")).toBeLessThan(transcript.indexOf("宇治はユーフォの舞台です"));
    expect(workbench.sentMessages).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("never hydrates the handoff entry — its conversation starts with the question", async () => {
    const { readConversationHistory, read } = withHistory(HISTORY);
    renderHost({ unseeded: true, initialUserMessage: "宇治の聖地を教えて", gatewayExtra: { readConversationHistory } });
    await flush();
    await flush();
    expect(read).not.toHaveBeenCalled();
    expect(transcriptText()).toContain("宇治の聖地を教えて");
  });

  it("a live turn after hydration appends after the restored rows", async () => {
    const { readConversationHistory } = withHistory(HISTORY);
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory } });
    await flush();
    await flush();
    await userEvent.type(composer(), "follow up{enter}");
    await flush();
    const transcript = transcriptText();
    expect(transcript.indexOf("宇治はユーフォの舞台です")).toBeLessThan(transcript.indexOf("follow up"));
  });

  it("mounts an empty transcript for a session with no persisted rows", async () => {
    const { readConversationHistory } = withHistory(undefined);
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory } });
    await flush();
    await flush();
    expect(transcriptText()).not.toContain("宇治の聖地を教えて");
  });
});

/* A deferred read: the history GET resolves only when the test says so —
 * the exact shape of the hydration race, with no clocks anywhere. */
function pendingHistory() {
  let resolve: (snapshot: ConversationHistorySnapshot) => void = () => undefined;
  const promise = new Promise<ConversationHistorySnapshot>((done) => { resolve = done; });
  const signals: (AbortSignal | undefined)[] = [];
  const read = vi.fn((_sessionId: string, signal?: AbortSignal) => { signals.push(signal); return promise; });
  return { readConversationHistory: read, signals, resolve };
}

/* Each send pushes that turn's answer into the same transport queue —
 * the honest per-turn streaming shape the race needs. */
function answeringGateway(base: MemoryWorkbenchGateway, answers: readonly (readonly SessionStreamPartV2[])[]): MemoryWorkbenchGateway {
  let sends = 0;
  const queue: SessionStreamPartV2[] = [];
  const waiters: ((result: IteratorResult<SessionStreamPartV2>) => void)[] = [];
  const push = (part: SessionStreamPartV2): void => {
    const waiter = waiters.shift();
    if (waiter === undefined) queue.push(part);
    else waiter({ done: false, value: part });
  };
  const iterate = async function* (): AsyncGenerator<SessionStreamPartV2> {
    for (;;) {
      const next = queue.shift();
      if (next !== undefined) { yield next; continue; }
      const result = await new Promise<IteratorResult<SessionStreamPartV2>>((resolve) => { waiters.push(resolve); });
      if (result.done) return;
      yield result.value;
    }
  };
  const transport: SessionStreamTransport = {
    parts: iterate(),
    send: () => { for (const part of answers[sends] ?? []) push(part); sends += 1; return Promise.resolve(); },
    close: () => undefined,
  };
  return Object.create(base, { openSessionStream: { value: () => Promise.resolve(transport) } }) as MemoryWorkbenchGateway;
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("the hydration race dedups the overlap", () => {
  it("a message sent while the history GET is in flight renders exactly once when the snapshot already contains it", async () => {
    /* The visitor typed "race message" while the GET was in flight; the
     * edge persisted the turn, so the resolving snapshot carries BOTH the
     * user's words and the fox's answer — the live transcript already has
     * them, and every bubble must render exactly once. */
    const pending = pendingHistory();
    const answers: readonly (readonly SessionStreamPartV2[])[] = [
      [{ type: "assistant_message", messageId: "turn-1/response", text: "raced answer" }],
    ];
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory: pending.readConversationHistory }, gatewayWrap: answeringGateway, answers });
    await flush();
    await userEvent.type(composer(), "race message{enter}");
    await flush();
    pending.resolve({ messages: [
      { id: "h-1", role: "user", text: "race message" },
      { id: "h-2", role: "assistant", text: "raced answer" },
    ] });
    await flush();
    await flush();
    const transcript = transcriptText();
    expect(occurrences(transcript, "race message")).toBe(1);
    expect(occurrences(transcript, "raced answer")).toBe(1);
  });

});

describe("the reconnect replay dedups what history already carried", () => {
  it("an assistant answer already in the restored history renders once even when the lane replays it", async () => {
    /* The reconnect lane replays the answer the snapshot already carried:
     * the overlap strip treats it as one continuous seam and the bubble
     * appears exactly once in the transcript. */
    const answers: readonly (readonly SessionStreamPartV2[])[] = [
      [{ type: "assistant_message", messageId: "turn-1/response", text: "replayed answer" }],
    ];
    const { readConversationHistory } = withHistory({ messages: [
      { id: "h-1", role: "user", text: "reconnect question" },
      { id: "h-2", role: "assistant", text: "replayed answer" },
    ] });
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory }, gatewayWrap: answeringGateway, answers });
    await flush();
    await flush();
    await userEvent.type(composer(), "reconnect question{enter}");
    await flush();
    await flush();
    const transcript = transcriptText();
    expect(occurrences(transcript, "reconnect question")).toBe(1);
    expect(occurrences(transcript, "replayed answer")).toBe(1);
  });

  it("unmounting aborts the signal the history read was handed", async () => {
    const pending = pendingHistory();
    const { unmount } = renderHost({ unseeded: true, gatewayExtra: { readConversationHistory: pending.readConversationHistory } });
    await flush();
    expect(pending.signals[0]?.aborted).toBe(false);
    unmount();
    expect(pending.signals[0]?.aborted).toBe(true);
  });

  it("a late resolution after unmount never writes the stale transcript", async () => {
    /* The resolution landing after the abort must not apply: the live()
     * guard inside the hook is what keeps a dead mount's history out of a
     * remounted session. */
    const pending = pendingHistory();
    const { unmount } = renderHost({ unseeded: true, gatewayExtra: { readConversationHistory: pending.readConversationHistory } });
    await flush();
    unmount();
    pending.resolve({ messages: [{ id: "h-x", role: "assistant", text: "stale words" }] });
    await flush();
    expect(document.querySelector("[role='log']")).toBeNull();
  });
});
