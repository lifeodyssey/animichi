/**
 * SUT: Probe A and Probe B — the ordinary turn retires the pending
 * clarification chips, and a stale hydration restore can never overwrite
 * a live offer or resurrect one the conversation already passed.
 */

import { describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { SessionStreamTransport } from "../../../src/platform/ports";
import { makeRuntime } from "./fixtures";

const USER = "user" as const;

function chipsOf(id: number, question: string, ids: readonly string[]): SessionStreamPartV2 {
  return { type: "micro_block", block: { kind: "ClarifyChoiceChips", question, choices: ids.map((c) => ({ id: c, label: c })), clarificationId: id } };
}

function streamPartsOf(parts: readonly SessionStreamPartV2[]): AsyncIterable<SessionStreamPartV2> {
  let index = 0;
  const next = (): Promise<IteratorResult<SessionStreamPartV2>> => {
    const part = index < parts.length ? parts[index] : undefined;
    index += 1;
    return Promise.resolve(part === undefined ? { done: true, value: undefined } : { done: false, value: part });
  };
  return { [Symbol.asyncIterator]() { return { next }; } };
}

function sessionWith(parts: readonly SessionStreamPartV2[], extra: Partial<SessionStreamTransport> = {}) {
  const { ports, workbench } = makeRuntime();
  const transport: SessionStreamTransport = { parts: streamPartsOf(parts), send: () => Promise.resolve(), close: () => undefined, ...extra };
  vi.spyOn(workbench, "openSessionStream").mockImplementation(() => Promise.resolve(transport));
  return createItinerarySession({ sessionId: "s-probes", ports });
}

async function flushMicrotasks(times = 60): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

function chipsCount(session: { snapshot: () => { microBlocks: readonly { kind: string }[] } }): number {
  return session.snapshot().microBlocks.filter((block) => block.kind === "ClarifyChoiceChips").length;
}

describe("Probe A: the ordinary turn retires the pending chips", () => {
  it("sendMessage after a clarification drops the chips to zero and rejects the old revision", async () => {
    const sent: (readonly [string, number | undefined])[] = [];
    const session = sessionWith([chipsOf(7, "which?", ["sat", "kum"])], {
      sendClarificationChoice: (choiceId, clarificationId) => { sent.push([choiceId, clarificationId]); return Promise.resolve("settled" as const); },
    });
    await vi.waitFor(() => { expect(chipsCount(session)).toBe(1); });
    void session.sendMessage("show Kyoto", USER);
    expect(chipsCount(session)).toBe(0);
    expect(session.act({ type: "answer_clarification", choiceId: "sat" }, USER).type).toBe("rejected");
    await flushMicrotasks();
    expect(sent).toEqual([]);
    session.dispose();
  });

  it("planPoints after a clarification retires the chips too", async () => {
    const session = sessionWith([chipsOf(7, "which?", ["sat", "kum"])]);
    await vi.waitFor(() => { expect(chipsCount(session)).toBe(1); });
    void session.planPoints(["a"], USER);
    expect(chipsCount(session)).toBe(0);
    session.dispose();
  });
});

describe("Probe B: the stale hydration restore never lands", () => {
  it("a live clarification survives a delayed restore of an older one", async () => {
    const session = sessionWith([chipsOf(2, "live ask", ["sat", "mio"])]);
    await vi.waitFor(() => { expect(chipsCount(session)).toBe(1); });
    session.restoreClarification({ question: "stale ask", clarificationId: 1, choices: [{ id: "sat", label: "sat" }, { id: "kum", label: "kum" }] });
    const active = session.snapshot().microBlocks.find((block) => block.kind === "ClarifyChoiceChips");
    expect(active?.kind === "ClarifyChoiceChips" ? active.question : "").toBe("live ask");
    expect(active?.kind === "ClarifyChoiceChips" ? active.clarificationId : 0).toBe(2);
    session.dispose();
  });

  it("an ordinary turn before the restore leaves zero chips resurrected", async () => {
    const session = sessionWith([]);
    await flushMicrotasks();
    void session.sendMessage("hello fox", USER);
    await flushMicrotasks();
    session.restoreClarification({ question: "stale ask", clarificationId: 1, choices: [{ id: "sat", label: "sat" }, { id: "kum", label: "kum" }] });
    expect(chipsCount(session)).toBe(0);
    session.dispose();
  });

  it("a pristine mount still re-arms the server's open question", async () => {
    /* The guard's other edge: with NO interaction since mount, hydration
     * must still land — the reload's whole point. */
    const session = sessionWith([]);
    await flushMicrotasks();
    session.restoreClarification({ question: "server ask", clarificationId: 7, choices: [{ id: "sat", label: "sat" }, { id: "kum", label: "kum" }] });
    expect(chipsCount(session)).toBe(1);
    session.dispose();
  });
});
