/**
 * SUT: `conversationTimeline` — the pure fold of restored history, live
 * user turns and per-turn assistant answers into one chronological render
 * order. Contracts: restored rows prefix everything verbatim; answers
 * insert directly after the user turn that answered them; answers whose
 * turn has no bubble yet still surface at the tail instead of vanishing;
 * and a host that restores nothing composes as if the prefix never ran.
 */

import { describe, expect, it } from "vitest";
import { conversationTimeline, liveEntriesOf, stripOverlap } from "../../../src/components/workbench/conversation-timeline";

const USER1 = { id: "u1", role: "user" as const, text: "宇治の聖地を教えて" };
const USER2 = { id: "u2", role: "user" as const, text: "桜の季節は？" };

function idsOf(timeline: readonly { id: string }[]): string[] {
  return timeline.map((entry) => entry.id);
}

describe("the pure timeline fold", () => {
  it("restored rows prefix every live turn in the order the edge persisted them", () => {
    const restored = [
      { id: "h-1", role: "user" as const, text: "old question" },
      { id: "h-2", role: "assistant" as const, text: "old answer" },
    ];
    const timeline = conversationTimeline([USER1], [], new Map(), restored);
    expect(idsOf(timeline).slice(0, 2)).toEqual(["restored-h-1", "restored-h-2"]);
  });

  it("composes identically when the restored prefix is omitted entirely", () => {
    const withDefault = conversationTimeline([USER1], [], new Map());
    const withEmpty = conversationTimeline([USER1], [], new Map(), []);
    expect(idsOf(withDefault)).toEqual(idsOf(withEmpty));
  });

  it("an answer inserts directly after the user turn that produced it", () => {
    const anchors = new Map([["m-1", 1]]);
    const answers = [{ id: "m-1", text: "宇治はユーフォの舞台です" }];
    const timeline = conversationTimeline([USER1, USER2], answers, anchors, []);
    expect(idsOf(timeline).indexOf("assistant-m-1")).toBe(idsOf(timeline).indexOf("u1") + 1);
    expect(idsOf(timeline).indexOf("assistant-m-1")).toBeLessThan(idsOf(timeline).indexOf("u2"));
  });

  it("an answer anchored beyond the live tail still renders instead of vanishing", () => {
    /* The stream can land an answer for a turn whose bubble has not entered
     * the array yet — a hydration race after reload. The timeline must
     * surface it at the tail rather than dropping the fox's words. */
    const anchors = new Map([["m-late", 5]]);
    const answers = [{ id: "m-late", text: "late answer" }];
    const timeline = conversationTimeline([USER1], answers, anchors, []);
    const ids = idsOf(timeline);
    expect(ids).toContain("assistant-m-late");
    expect(ids.indexOf("assistant-m-late")).toBeGreaterThan(ids.indexOf("u1"));
  });

});

describe("the live entries the seam trim compares", () => {
  it("liveEntriesOf places every answer at its persisted anchor — the exact rendered order", () => {
    /* Two user turns with answers anchored after their own questions:
     * an empty anchor memory would float both answers to the tail and
     * read q1,q2,a1,a2 — an order the visitor never saw, which is exactly
     * how the multi-turn race duplicated history before this fix. */
    const users = [
      { id: "turn-1", role: "user" as const, text: "q1" },
      { id: "turn-2", role: "user" as const, text: "q2" },
    ];
    const answers = [
      { id: "turn-1/response", text: "a1" },
      { id: "turn-2/response", text: "a2" },
    ];
    const anchors = new Map<string, number>([["turn-1/response", 1], ["turn-2/response", 2]]);
    const entries = liveEntriesOf(users, answers, anchors);
    expect(entries.map((entry) => entry.text)).toEqual(["q1", "a1", "q2", "a2"]);
    expect(anchors.get("turn-1/response")).toBe(1);
  });
});

describe("the reconnect merge and the one-shot seam trim", () => {
  it("a reconnect-prefixed answer drops the matching trailing restored row — live wins once", () => {
    /* The operation stream replays what history already persisted: the
     * restored tail yields so the visitor reads the answer exactly once. */
    const restored = [
      { id: "h-1", role: "user" as const, text: "old question" },
      { id: "h-2", role: "assistant" as const, text: "replayed answer" },
    ];
    const answers = [{ id: "reconnect-op-1/response", text: "replayed answer" }];
    const timeline = conversationTimeline([], answers, new Map(), restored);
    const texts = timeline.map((entry) => entry.text);
    expect(texts.filter((text) => text === "replayed answer")).toHaveLength(1);
    expect(texts).toContain("old question");
  });

  it("a non-reconnect answer never touches the restored rows — identical text or not", () => {
    const restored = [{ id: "h-2", role: "assistant" as const, text: "same words" }];
    const answers = [{ id: "turn-1/response", text: "same words" }];
    const timeline = conversationTimeline([], answers, new Map(), restored);
    expect(timeline.map((entry) => entry.text).filter((text) => text === "same words")).toHaveLength(2);
  });

  it("the one-shot seam trim strips exactly the overlap and nothing more", () => {
    /* stripOverlap is the hydration hook's single settlement-instant call:
     * a snapshot whose tail matches the live prefix drops that tail, a
     * snapshot with no overlap survives verbatim, and a partial overlap
     * strips only the matching rows. */
    const restored = [
      { id: "h-1", role: "user" as const, text: "older" },
      { id: "h-2", role: "user" as const, text: "race" },
      { id: "h-3", role: "assistant" as const, text: "raced answer" },
    ];
    const live = [
      { role: "user", text: "race" },
      { role: "assistant", text: "raced answer" },
    ];
    expect(stripOverlap(restored, live).map((row) => row.id)).toEqual(["h-1"]);
    expect(stripOverlap(restored, []).map((row) => row.id)).toEqual(["h-1", "h-2", "h-3"]);
    const unrelated = [{ role: "user", text: "different" }];
    expect(stripOverlap(restored, unrelated)).toHaveLength(3);
  });

  it("an answer that arrived before any user turn keeps leading once turns exist", () => {
    /* The anchor map is the host's memory across renders: a seed answer
     * replayed while the transcript was still empty anchored at zero, and
     * when the visitor's first bubble enters the answer keeps its lead —
     * it must never be rewritten as a reply to a question it preceded. */
    const anchors = new Map<string, number>();
    const answers = [{ id: "m-0", text: "replayed seed answer" }];
    conversationTimeline([], answers, anchors, []);
    const timeline = conversationTimeline([USER1], answers, anchors, []);
    expect(idsOf(timeline).indexOf("assistant-m-0")).toBeLessThan(idsOf(timeline).indexOf("u1"));
  });
});
