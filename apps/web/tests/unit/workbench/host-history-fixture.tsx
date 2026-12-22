/**
 * Shared harness for the hydration-history host tests: the scripted
 * snapshot, the deferred read, the per-turn answering gateway, and the
 * transcript probes both files assert through.
 */

import { screen } from "@testing-library/react";
import { vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import type { ConversationHistorySnapshot, SessionStreamTransport } from "../../../src/platform/ports";
import type { MemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { firstOf } from "./host-harness";

export const HISTORY: ConversationHistorySnapshot = {
  messages: [
    { id: "h-1", role: "user", text: "宇治の聖地を教えて" },
    { id: "h-2", role: "assistant", text: "宇治はユーフォの舞台です" },
  ],
};

export function transcriptText(): string {
  return screen.getByRole("log").textContent;
}

export function composer(): HTMLTextAreaElement {
  return firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" })) as HTMLTextAreaElement;
}

export function withHistory(messages: ConversationHistorySnapshot | undefined) {
  const read = vi.fn(() => Promise.resolve(messages ?? { messages: [] }));
  return { readConversationHistory: read, read };
}

/* A deferred read: the history GET resolves only when the test says so —
 * the exact shape of the hydration race, with no clocks anywhere. */
export function pendingHistory() {
  let resolve: (snapshot: ConversationHistorySnapshot) => void = () => undefined;
  const promise = new Promise<ConversationHistorySnapshot>((done) => { resolve = done; });
  const signals: (AbortSignal | undefined)[] = [];
  const read = vi.fn((_sessionId: string, signal?: AbortSignal) => { signals.push(signal); return promise; });
  return { readConversationHistory: read, signals, resolve };
}

/* Each send pushes that turn's answer into the same transport queue —
 * the honest per-turn streaming shape the race needs. */
export function answeringGateway(base: MemoryWorkbenchGateway, answers: readonly (readonly SessionStreamPartV2[])[]): MemoryWorkbenchGateway {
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

export function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

export function bubbleOrder(): readonly string[] {
  return [...screen.getByRole("log").querySelectorAll("[data-role], li, article, div")]
    .map((node) => node.textContent)
    .filter((text) => text !== "");
}
