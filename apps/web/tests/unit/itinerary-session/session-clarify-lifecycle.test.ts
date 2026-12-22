/**
 * SUT: the clarification offer lifecycle in `ItinerarySession` — one active
 * offer at a time, superseded chips retire off the rail, a successful pick
 * retires the answered offer, a retryable failure retains it, and the
 * reload re-arm restores exactly the server's open question.
 */

import { describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { SessionStreamTransport } from "../../../src/platform/ports";
import { makeRuntime } from "./fixtures";

const USER = "user" as const;

function chipsOf(id: number | undefined, question: string, ids: readonly string[]): SessionStreamPartV2 {
  const base = { kind: "ClarifyChoiceChips" as const, question, choices: ids.map((choice) => ({ id: choice, label: choice })) };
  const block = id === undefined ? base : { ...base, clarificationId: id };
  return { type: "micro_block", block };
}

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

function sessionWith(parts: readonly SessionStreamPartV2[], extra: Partial<SessionStreamTransport>) {
  const { ports, workbench } = makeRuntime();
  const transport: SessionStreamTransport = {
    parts: streamPartsOf(parts),
    send: () => Promise.resolve(),
    close: () => undefined,
    ...extra,
  };
  vi.spyOn(workbench, "openSessionStream").mockImplementation(() => Promise.resolve(transport));
  return createItinerarySession({ sessionId: "s-lifecycle", ports });
}

async function flushMicrotasks(times = 60): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

function chipsBlocks(session: { snapshot: () => { microBlocks: readonly { kind: string }[] } }): number {
  return session.snapshot().microBlocks.filter((block) => block.kind === "ClarifyChoiceChips").length;
}

describe("one active clarification offer at a time", () => {
  it("a second offer retires the first off the rail — the old chips are gone", async () => {
    /* Two ambiguous questions with overlapping candidate ids: revision 1's
     * chips must not linger clickable under revision 2's question. */
    const session = sessionWith([chipsOf(1, "first ask", ["sat", "kum"]), chipsOf(2, "second ask", ["sat", "mio"])], {});
    await vi.waitFor(() => { expect(session.snapshot().microBlocks.length).toBeGreaterThan(0); });
    await flushMicrotasks();
    expect(chipsBlocks(session)).toBe(1);
    const view = session.snapshot();
    const active = view.microBlocks.find((block) => block.kind === "ClarifyChoiceChips");
    expect(active?.kind === "ClarifyChoiceChips" ? active.question : "").toBe("second ask");
    expect(session.act({ type: "answer_clarification", choiceId: "mio" }, USER).type).toBe("accepted");
    session.dispose();
  });

  it("a successful pick retires the answered chips from the rail", async () => {
    const session = sessionWith([chipsOf(2, "which?", ["sat", "kum"])], {
      sendClarificationChoice: () => Promise.resolve("settled" as const),
    });
    await vi.waitFor(() => { expect(chipsBlocks(session)).toBe(1); });
    session.act({ type: "answer_clarification", choiceId: "sat" }, USER);
    await vi.waitFor(() => { expect(chipsBlocks(session)).toBe(0); });
    session.dispose();
  });

  it("a retryable failure RETAINS the chips so the visitor can tap again", async () => {
    const session = sessionWith([chipsOf(2, "which?", ["sat", "kum"])], {
      sendClarificationChoice: () => Promise.reject(new Error("upstream died")),
    });
    await vi.waitFor(() => { expect(chipsBlocks(session)).toBe(1); });
    session.act({ type: "answer_clarification", choiceId: "sat" }, USER);
    await vi.waitFor(() => { expect(session.snapshot().error).toBe("upstream_unavailable"); });
    expect(chipsBlocks(session)).toBe(1);
    session.dispose();
  });

  it("the pick passes the active offer's revision down the transport", async () => {
    const sent: (readonly [string, number | undefined])[] = [];
    const session = sessionWith([chipsOf(2, "which?", ["sat", "kum"])], {
      sendClarificationChoice: (choiceId, clarificationId) => { sent.push([choiceId, clarificationId]); return Promise.resolve("settled" as const); },
    });
    await vi.waitFor(() => { expect(chipsBlocks(session)).toBe(1); });
    session.act({ type: "answer_clarification", choiceId: "sat" }, USER);
    await vi.waitFor(() => { expect(sent).toHaveLength(1); });
    expect(sent[0]).toEqual(["sat", 2]);
    session.dispose();
  });
});

describe("the reload re-arm", () => {
  it("restoreClarification installs exactly the server's open question as the active offer", async () => {
    const session = sessionWith([], {});
    await flushMicrotasks();
    session.restoreClarification({ question: "server question", clarificationId: 7, choices: [{ id: "sat", label: "Satou" }, { id: "kum", label: "Kumiko" }] });
    const view = session.snapshot();
    const active = view.microBlocks.find((block) => block.kind === "ClarifyChoiceChips");
    expect(active?.kind === "ClarifyChoiceChips" ? active.question : "").toBe("server question");
    expect(session.act({ type: "answer_clarification", choiceId: "sat" }, USER).type).toBe("accepted");
    session.dispose();
  });
});
