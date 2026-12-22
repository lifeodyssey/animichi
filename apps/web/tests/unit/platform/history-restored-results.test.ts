/**
 * SUT: the restored search-results projection at the wire level — the
 * persisted `response_data` of a completed search becomes the snapshot's
 * selectable spots through the exact shared validator the live stream
 * uses: malformed rows drop one by one, the cap is the contract's six,
 * an older search is superseded by a newer one, and the scan spans
 * EVERY page — a search on page two restores as surely as page one.
 */

import { describe, expect, it } from "vitest";
import { readAllHistoryPages } from "../../../src/platform/workbench/history-reader";

function row(role: string, content: string, extras?: Record<string, unknown>): Record<string, unknown> {
  return { role, content, created_at: "2026-01-01T00:00:00Z", ...extras };
}

function page(messages: readonly Record<string, unknown>[], nextOffset: number | null): Record<string, unknown> {
  return { messages, revision: 1, next_offset: nextOffset };
}

/* The real `historyAnswer` shape: `publicAnswerFields` over the validated
 * response envelope, rows inside `data.results.rows`. */
function searchRow(rows: readonly Record<string, unknown>[], message = "found"): Record<string, unknown> {
  return row("assistant", message, {
    response_data: {
      intent: "search_nearby", status: "ok", success: true, message,
      data: { results: { kind: "nearby", rows: [...rows], row_count: rows.length } },
    },
  });
}

function spot(id: string, name: string): Record<string, unknown> {
  return { id, name, latitude: 34.8, longitude: 135.8 };
}

/* The stream lane's projection of the same rows, for the byte-identity proof. */
async function streamProjectedPoints(rows: readonly Record<string, unknown>[]): Promise<unknown> {
  const { agentStreamState, translateChunk } = await import("../../../src/platform/workbench/chat-stream-adapter");
  const state = agentStreamState();
  const chunk = searchRow(rows) as { response_data: unknown };
  const events = translateChunk(state, JSON.stringify({ type: "data-response", id: "response", data: chunk.response_data }));
  const resultsEvent = events.find((event) => event.type === "results");
  return resultsEvent?.type === "results" ? resultsEvent.points : [];
}

describe("the restored search-results projection", () => {
  it("a completed search restores its validated spots", async () => {
    const one = page([row("user", "nearby?"), searchRow([spot("byodo-in", "平等院"), spot("uji-bridge", "宇治橋")])], null);
    const snapshot = await readAllHistoryPages(() => Promise.resolve(one));
    expect(snapshot.restoredSearchResults).toEqual([{ id: "byodo-in", name: "平等院" }, { id: "uji-bridge", name: "宇治橋" }]);
  });

  it("malformed rows drop individually and the cap holds at six", async () => {
    const rows = [
      ...Array.from({ length: 8 }, (_, index) => spot(`p-${String(index)}`, `Spot ${String(index)}`)),
      { id: "", name: "no id" },
      { id: "ghost" },
      { broken: "garbage" },
    ];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page([searchRow(rows)], null)));
    expect(snapshot.restoredSearchResults).toHaveLength(6);
    expect(snapshot.restoredSearchResults?.at(-1)).toEqual({ id: "p-5", name: "Spot 5" });
  });

  it("the newest completed search supersedes every older one", async () => {
    const rows = [
      searchRow([spot("old-spot", "古い")], "older"),
      row("user", "again"),
      searchRow([spot("new-spot", "新しい")], "newer"),
    ];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null)));
    expect(snapshot.restoredSearchResults).toEqual([{ id: "new-spot", name: "新しい" }]);
  });

  it("a conversation without any completed search restores nothing", async () => {
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page([row("user", "hi"), row("assistant", "hello")], null)));
    expect(snapshot.restoredSearchResults).toBeUndefined();
  });

  it("the newest EMPTY search supersedes — zero rows, zero resurrection of older spots", async () => {
    /* The probe: an older search with spots, a newer empty search — the
     * empty one IS the visitor's last answer, so nothing may restore. */
    const rows = [
      searchRow([spot("old-spot", "古い")], "older"),
      row("user", "again"),
      searchRow([], "nothing found"),
    ];
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page(rows, null)));
    expect(snapshot.restoredSearchResults).toBeUndefined();
  });

  it("a search finding zero valid rows restores nothing", async () => {
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page([searchRow([{ id: "", name: "broken" }])], null)));
    expect(snapshot.restoredSearchResults).toBeUndefined();
  });

});

describe("the projection across pages and lanes", () => {
  it("the scan spans pages: a completed search on page two restores", async () => {
    /* The two-page defect class: a first-page-only scan would silently
     * drop exactly the recent tail the reload needs. */
    const filler = Array.from({ length: 50 }, (_, index) => row("user", `filler-${String(index)}`));
    const pages = new Map([
      [0, page([...filler], 50)],
      [50, page([searchRow([spot("tail-spot", "尾のスポット")])], null)],
    ]);
    const snapshot = await readAllHistoryPages((offset) => Promise.resolve(pages.get(offset)));
    expect(snapshot.restoredSearchResults).toEqual([{ id: "tail-spot", name: "尾のスポット" }]);
  });

  it("the live stream and the reload project byte-identical points", async () => {
    /* The shared-projector proof: the same wire rows produce the same
     * validated points in the stream translation. */
    const rows = [spot("byodo-in", "平等院"), { id: "broken" }];
    const streamPoints = await streamProjectedPoints(rows);
    const snapshot = await readAllHistoryPages(() => Promise.resolve(page([searchRow(rows)], null)));
    expect(streamPoints).toEqual(snapshot.restoredSearchResults);
  });
});
