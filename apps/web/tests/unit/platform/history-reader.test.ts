/**
 * SUT: the paginated conversation-history read — the `next_offset` loop,
 * the stable cumulative identities, the stalled-cursor guard, and the
 * pending-clarification projection across every accumulated page.
 */

import { describe, expect, it } from "vitest";
import { HistoryCursorStalledError, readAllHistoryPages } from "../../../src/platform/workbench/history-reader";

function row(role: string, content: string, extras?: Record<string, unknown>): Record<string, unknown> {
  return { role, content, created_at: "2026-01-01T00:00:00Z", ...extras };
}

function page(messages: readonly Record<string, unknown>[], nextOffset: number | null, pending?: number | null): Record<string, unknown> {
  return { messages, revision: 1, next_offset: nextOffset, ...(pending === undefined ? {} : { pending_clarification_id: pending }) };
}

function clarifyRow(id: number, candidates: readonly unknown[], message = "Which one?"): Record<string, unknown> {
  return row("assistant", message, { response_data: { intent: "clarify", message, data: { clarification_id: id, candidates } } });
}

const CANDIDATES = [
  { id: "sat", title: "Satou" },
  { id: "kum", title: "Kumiko" },
];

function manyRows(count: number, prefix: string): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, index) => row(index % 2 === 0 ? "user" : "assistant", `${prefix}-${String(index)}`));
}

describe("the paginated transcript read", () => {
  it("a two-page conversation accumulates every row in order with unique stable ids", async () => {
    /* The server answers 100 rows then 10: the first read alone would
     * silently drop the recent tail — exactly the rows a reload needs. */
    const pages = new Map([[0, page(manyRows(100, "row"), 100)], [100, page(manyRows(10, "tail"), null)]]);
    const snapshot = await readAllHistoryPages((offset) => Promise.resolve(pages.get(offset)));
    expect(snapshot.messages).toHaveLength(110);
    expect(snapshot.messages.at(-1)?.text).toBe("tail-9");
    expect(new Set(snapshot.messages.map((entry) => entry.id)).size).toBe(110);
  });

  it("a stalled cursor terminates as an error instead of looping forever", async () => {
    const stuck = page([row("user", "hello")], 0);
    await expect(readAllHistoryPages(() => Promise.resolve(stuck))).rejects.toBeInstanceOf(HistoryCursorStalledError);
  });

  it("a single-page read keeps the run verdict of the page", async () => {
    const one = { ...page([row("user", "hi")], null), run: { run_id: "run-1", status: "running" } };
    const snapshot = await readAllHistoryPages(() => Promise.resolve(one));
    expect(snapshot.activeRunId).toBe("run-1");
  });
});

  it("tool and system rows never become bubbles, and empty rows drop", async () => {
    const rows = [row("tool", "result"), row("user", "  "), row("assistant", "answer")];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null)));
    expect(snapshot.messages).toHaveLength(1);
    expect(snapshot.messages[0]?.text).toBe("answer");
  });

  it("an assistant row prefers its response_data message over raw content", async () => {
    const rows = [row("assistant", "raw", { response_data: { message: "polished" } })];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null)));
    expect(snapshot.messages[0]?.text).toBe("polished");
  });

  it("an assistant row without response_data falls back to content", async () => {
    const rows = [row("assistant", "plain content")];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null)));
    expect(snapshot.messages[0]?.text).toBe("plain content");
  });

  it("the page cap terminates the read instead of following forever", async () => {
    /* A pathological cursor that always advances must still stop: the cap
     * reads its pages and finishes with what it has, never loops. */
    let fetches = 0;
    const endless = (offset: number): Promise<unknown> => {
      fetches += 1;
      return Promise.resolve(page(manyRows(100, `p${String(offset)}`), offset + 100));
    };
    const snapshot = await readAllHistoryPages(endless);
    expect(fetches).toBe(12);
    expect(snapshot.messages.length).toBeGreaterThan(0);
  });

describe("the pending clarification projection", () => {
  it("the matching clarify row re-arms with its question, choices and revision", async () => {
    const rows = [row("user", "uji?"), clarifyRow(7, CANDIDATES)];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null, 7)));
    expect(snapshot.pendingClarification).toMatchObject({ question: "Which one?", clarificationId: 7 });
    expect(snapshot.pendingClarification?.choices.map((choice) => choice.id)).toEqual(["sat", "kum"]);
  });

  it("a pending clarification on the SECOND page is found across the accumulated rows", async () => {
    const pages = new Map([[0, page(manyRows(100, "row"), 100)], [100, page([clarifyRow(3, CANDIDATES)], null, 3)]]);
    const snapshot = await readAllHistoryPages((offset) => Promise.resolve(pages.get(offset)));
    expect(snapshot.pendingClarification?.clarificationId).toBe(3);
  });

  it("a null verdict yields no pending clarification even when a clarify row exists", async () => {
    const rows = [clarifyRow(7, CANDIDATES)];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null, null)));
    expect(snapshot.pendingClarification).toBeUndefined();
  });

  it("an absent verdict keeps every clarify row read-only", async () => {
    const rows = [clarifyRow(7, CANDIDATES)];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null)));
    expect(snapshot.pendingClarification).toBeUndefined();
  });

  it("malformed candidates never reach the choices — the row re-arms only when two valid ones remain", async () => {
    const rows = [clarifyRow(7, [null, "junk", { id: "sat", title: "Satou" }, { id: "kum", title: "Kumiko" }])];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null, 7)));
    expect(snapshot.pendingClarification?.choices).toHaveLength(2);
  });

  it("a verdict whose row offers fewer than two valid choices re-arms nothing", async () => {
    const rows = [clarifyRow(7, [{ id: "sat", title: "Satou" }])];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null, 7)));
    expect(snapshot.pendingClarification).toBeUndefined();
  });

  it("a numeric bangumi_id candidate stringifies into a choice id", async () => {
    const rows = [clarifyRow(7, [{ bangumi_id: 42, name: "Forty Two" }, { id: "sat", title: "Satou" }])];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null, 7)));
    expect(snapshot.pendingClarification?.choices[0]).toEqual({ id: "42", label: "Forty Two" });
  });

  it("a verdict naming a DIFFERENT revision re-arms nothing from the older row", async () => {
    const rows = [clarifyRow(1, CANDIDATES, "first ask"), clarifyRow(2, CANDIDATES, "second ask")];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null, 2)));
    expect(snapshot.pendingClarification?.question).toBe("second ask");
  });
});
