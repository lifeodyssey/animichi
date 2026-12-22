/**
 * SUT: the clarification pick's turn lifecycle in `ItinerarySession` —
 * the chip click that carries a real turn on transports with a selection
 * channel. Contracts: the synchronous acceptance never changes; a
 * channel-capable transport marks the turn active, sends the choice and
 * settles cleanly; a transport failure surfaces the typed error and
 * unlocks the composer; a channel-less transport keeps the legacy
 * local-only behavior; and a click while a turn is already in flight
 * never double-sends.
 */

import { describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { SessionStreamTransport } from "../../../src/platform/ports";
import { makeRuntime } from "./fixtures";

const USER = "user" as const;

const CLARIFY: SessionStreamPartV2 = {
  type: "micro_block",
  block: { kind: "ClarifyChoiceChips", question: "Which day?", choices: [{ id: "sat", label: "Saturday" }, { id: "sun", label: "Sunday" }] },
};

/* An async iterator that replays the scripted parts then ends — written
 * as an object because a bare async generator's await-less body trips the
 * same lint the manual shape exists to satisfy. */
function streamPartsOf(parts: readonly SessionStreamPartV2[]): AsyncIterable<SessionStreamPartV2> {
  let index = 0;
  const next = (): Promise<IteratorResult<SessionStreamPartV2>> => {
    const part = index < parts.length ? parts[index] : undefined;
    index += 1;
    const result: IteratorResult<SessionStreamPartV2> = part === undefined ? { done: true, value: undefined } : { done: false, value: part };
    return Promise.resolve(result);
  };
  return { [Symbol.asyncIterator]() { return { next }; } };
}

function transportWith(parts: readonly SessionStreamPartV2[], extra: Partial<SessionStreamTransport>, sent?: string[]): SessionStreamTransport {
  return {
    parts: streamPartsOf(parts),
    send: (message: string) => { sent?.push(message); return Promise.resolve(); },
    close: () => undefined,
    ...extra,
  };
}

function clarifyingSession(extra: Partial<SessionStreamTransport>, sent?: string[]) {
  const { ports, workbench } = makeRuntime();
  const transport = transportWith([CLARIFY], extra, sent);
  vi.spyOn(workbench, "openSessionStream").mockImplementation(() => Promise.resolve(transport));
  const session = createItinerarySession({ sessionId: "s-clarify", ports });
  return { session, workbench, transport };
}

async function chipsReady(session: { snapshot: () => { microBlocks: readonly unknown[] } }): Promise<void> {
  await vi.waitFor(() => { expect(session.snapshot().microBlocks).toHaveLength(1); });
}


/* The pick's fire-and-forget send chain is microtask-bound end to end —
 * the transport handoff, the begin/commit writes and the settle all run
 * inside promise continuations, so a fixed flush outlasts them without
 * touching a wall clock. */
async function flushMicrotasks(times = 50): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

describe("the chip click rides the selection channel", () => {
  it("a successful pick marks the turn, sends the choice and settles cleanly", async () => {
    const choices: string[] = [];
    const { session } = clarifyingSession({
      sendClarificationChoice: (choiceId) => { choices.push(choiceId); return Promise.resolve("settled" as const); },
    });
    await chipsReady(session);
    expect(session.act({ type: "answer_clarification", choiceId: "sat" }, USER).type).toBe("accepted");
    await vi.waitFor(() => { expect(choices).toEqual(["sat"]); });
    await vi.waitFor(() => { expect(session.snapshot().turnActive).not.toBe(true); });
    expect(session.snapshot().error).toBeUndefined();
    session.dispose();
  });

  it("a failed pick send surfaces the typed error and unlocks the composer", async () => {
    const { session } = clarifyingSession({
      sendClarificationChoice: () => Promise.reject(new Error("upstream refused")),
    });
    await chipsReady(session);
    expect(session.act({ type: "answer_clarification", choiceId: "sat" }, USER).type).toBe("accepted");
    await vi.waitFor(() => { expect(session.snapshot().error).toBe("upstream_unavailable"); });
    expect(session.snapshot().turnActive).not.toBe(true);
    session.dispose();
  });

  it("a channel-less transport keeps the local-only behavior — no turn, no crash", async () => {
    const { session } = clarifyingSession({});
    await chipsReady(session);
    expect(session.act({ type: "answer_clarification", choiceId: "sat" }, USER).type).toBe("accepted");
    await flushMicrotasks();
    expect(session.snapshot().turnActive).not.toBe(true);
    expect(session.snapshot().error).toBeUndefined();
    session.dispose();
  });

});

describe("the pick's in-flight and disposal edges", () => {
  it("an ordinary in-flight turn retires the chips — the stale click is rejected and never sends", async () => {
    /* The typed message must still be in flight when the chip is clicked —
     * the send promise never settles, so the turn stays active. Starting
     * that ordinary turn already answered the pending question with the
     * visitor's own words: the chips retired with it, so the stale click
     * finds no choice and the pick never reaches the wire. */
    const choices: string[] = [];
    const { session } = clarifyingSession({
      send: () => new Promise(() => undefined),
      sendClarificationChoice: (choiceId) => { choices.push(choiceId); return new Promise<never>(() => undefined); },
    });
    await chipsReady(session);
    void session.sendMessage("still busy", USER);
    await vi.waitFor(() => { expect(session.snapshot().turnActive).toBe(true); });
    expect(session.act({ type: "answer_clarification", choiceId: "sat" }, USER).type).toBe("rejected");
    await flushMicrotasks();
    expect(choices).toEqual([]);
    session.dispose();
  });

  it("the settle after disposal never commits — the session dies quietly", async () => {
    let release: () => void = () => undefined;
    const { session } = clarifyingSession({
      sendClarificationChoice: () => new Promise<"settled">((resolve) => { release = () => { resolve("settled"); }; }),
    });
    await chipsReady(session);
    session.act({ type: "answer_clarification", choiceId: "sat" }, USER);
    await vi.waitFor(() => { expect(session.snapshot().turnActive).toBe(true); });
    /* The revision is the settle's only possible write: a quiet revision
     * after the release proves the post-disposal settle never committed. */
    const revision = session.snapshot().revision;
    session.dispose();
    release();
    await flushMicrotasks();
    expect(session.snapshot().revision).toBe(revision);
  });
});
