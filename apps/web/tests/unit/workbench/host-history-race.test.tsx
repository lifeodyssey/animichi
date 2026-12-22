/**
 * @vitest-environment jsdom
 *
 * SUT: the hydration seam and its one-shot trim — the overlap the in-flight
 * race produces, the reconnect replay's merge with history, and the
 * intentional repeats hydration must never eat. The trim runs exactly once
 * at the settlement instant; everything after it is verbatim.
 */

import { cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { flush, renderHost } from "./host-harness";
import { answeringGateway, composer, occurrences, pendingHistory, transcriptText, withHistory } from "./host-history-fixture";

afterEach(cleanup);

function answer(text: string, messageId = "turn-1/response"): readonly (readonly SessionStreamPartV2[])[] {
  return [[{ type: "assistant_message", messageId, text }]];
}

describe("the hydration race dedups the overlap", () => {
  it("a message sent while the history GET is in flight renders exactly once, in exact order", async () => {
    /* The visitor typed "race message" while the GET was in flight; the
     * edge persisted the turn, so the resolving snapshot carries BOTH the
     * user's words and the fox's answer — the live transcript already has
     * them, and every bubble must render exactly once, in order. */
    const pending = pendingHistory();
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory: pending.readConversationHistory }, gatewayWrap: answeringGateway, answers: answer("raced answer") });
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
    expect(transcript.indexOf("race message")).toBeLessThan(transcript.indexOf("raced answer"));
  });
});

describe("the multi-turn hydration race", () => {
  it("two turns completed before the GET resolves never duplicate — exact order q1, a1, q2, a2", async () => {
    /* The visitor finished BOTH turns while the history GET was in
     * flight: turn one's answer anchored after question one, turn two's
     * after question two. The resolving snapshot carries turn one, which
     * the live transcript ALREADY holds at its own positions — the seam
     * trim must read the true interleaving, or the overlap never matches
     * and both bubbles render twice. */
    const pending = pendingHistory();
    const turns: readonly (readonly SessionStreamPartV2[])[] = [
      [{ type: "assistant_message", messageId: "turn-1/response", text: "first answer" }],
      [{ type: "assistant_message", messageId: "turn-2/response", text: "second answer" }],
    ];
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory: pending.readConversationHistory }, gatewayWrap: answeringGateway, answers: turns });
    await flush();
    await userEvent.type(composer(), "first question{enter}");
    await flush();
    await userEvent.type(composer(), "second question{enter}");
    await flush();
    pending.resolve({ messages: [
      { id: "h-1", role: "user", text: "first question" },
      { id: "h-2", role: "assistant", text: "first answer" },
    ] });
    await flush();
    await flush();
    const transcript = transcriptText();
    expect(occurrences(transcript, "first question")).toBe(1);
    expect(occurrences(transcript, "first answer")).toBe(1);
    expect(occurrences(transcript, "second question")).toBe(1);
    expect(occurrences(transcript, "second answer")).toBe(1);
    expect(transcript.indexOf("first question")).toBeLessThan(transcript.indexOf("first answer"));
    expect(transcript.indexOf("first answer")).toBeLessThan(transcript.indexOf("second question"));
    expect(transcript.indexOf("second question")).toBeLessThan(transcript.indexOf("second answer"));
  });
});

describe("the reconnect replay dedups what history already carried", () => {
  it("a reconnect-prefixed answer matching the trailing restored row renders exactly one bubble", async () => {
    /* The genuine reconnect shape: the operation stream's messageId carries
     * the reconnect- prefix the edge adapter mints, and the persisted
     * transcript already holds that very answer — the trailing restored row
     * yields to the live stream, so the visitor reads the fox once. */
    const { readConversationHistory } = withHistory({ messages: [
      { id: "h-1", role: "user", text: "reconnect question" },
      { id: "h-2", role: "assistant", text: "replayed answer" },
    ] });
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory }, gatewayWrap: answeringGateway, answers: answer("replayed answer", "reconnect-op-1/response") });
    await flush();
    await flush();
    await userEvent.type(composer(), "reconnect question{enter}");
    await flush();
    await flush();
    expect(occurrences(transcriptText(), "replayed answer")).toBe(1);
  });

  it("an ordinary answer never dedups against the restored rows — repeats without the prefix stay verbatim", async () => {
    const { readConversationHistory } = withHistory({ messages: [
      { id: "h-1", role: "user", text: "reconnect question" },
      { id: "h-2", role: "assistant", text: "replayed answer" },
    ] });
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory }, gatewayWrap: answeringGateway, answers: answer("replayed answer") });
    await flush();
    await flush();
    await userEvent.type(composer(), "reconnect question{enter}");
    await flush();
    await flush();
    expect(occurrences(transcriptText(), "replayed answer")).toBe(2);
  });
});

describe("intentional repeats after hydration are never stripped", () => {
  it("restored user-only rows plus the same message again render three rows in exact order", async () => {
    const { readConversationHistory } = withHistory({ messages: [{ id: "h-1", role: "user", text: "same" }] });
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory }, gatewayWrap: answeringGateway, answers: answer("answer") });
    await flush();
    await flush();
    await userEvent.type(composer(), "same{enter}");
    await flush();
    await flush();
    const transcript = transcriptText();
    expect(occurrences(transcript, "same")).toBe(2);
    expect(occurrences(transcript, "answer")).toBe(1);
    expect(transcript.indexOf("answer")).toBeGreaterThan(transcript.lastIndexOf("same"));
  });

  it("a full exchange repeated verbatim renders four rows in exact DOM order", async () => {
    /* The exact probe DeepSeek ran: the visitor intentionally re-asks the
     * restored question and the fox answers the same answer — all four
     * rows render, in the order the conversation actually happened. */
    const { readConversationHistory } = withHistory({ messages: [
      { id: "h-1", role: "user", text: "same" },
      { id: "h-2", role: "assistant", text: "answer-1" },
    ] });
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory }, gatewayWrap: answeringGateway, answers: answer("answer-1") });
    await flush();
    await flush();
    await userEvent.type(composer(), "same{enter}");
    await flush();
    await flush();
    const transcript = transcriptText();
    expect(occurrences(transcript, "same")).toBe(2);
    expect(occurrences(transcript, "answer-1")).toBe(2);
    const first = transcript.indexOf("same");
    const second = transcript.indexOf("answer-1");
    const third = transcript.indexOf("same", first + 1);
    const fourth = transcript.indexOf("answer-1", second + 1);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    expect(third).toBeGreaterThan(second);
    expect(fourth).toBeGreaterThan(third);
  });
});
