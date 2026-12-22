/**
 * @vitest-environment jsdom
 *
 * SUT: the reloaded search-results row — a conversation whose persisted
 * history ended in a completed nearby search restores its selectable
 * spots on mount: zero search replay, zero automatic draft planning,
 * and tapping a restored spot rides the exact `planPoints` lane the
 * live row uses. The staleness guard holds too: hydration landing after
 * the visitor already moved never resurrects dead buttons.
 */

import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationHistorySnapshot } from "../../../src/platform/ports";
import { firstOf, flush, renderHost } from "./host-harness";
import { answeringGateway, composer, pendingHistory, transcriptText, withHistory } from "./host-history-fixture";

afterEach(cleanup);

function visible(text: string): HTMLElement {
  const found = screen.queryAllByText(text);
  if (found.length === 0) throw new Error(`missing: ${text}`);
  return firstOf(found);
}

/* The snapshot the edge's history projection yields for a completed
 * search: transcript rows plus the validated spots. */
function historyWithResults(): ConversationHistorySnapshot {
  return {
    messages: [
      { id: "h-1", role: "user", text: "宇治の近くで探して" },
      { id: "h-2", role: "assistant", text: "2件見つかりました" },
    ],
    restoredSearchResults: [{ id: "byodo-in", name: "平等院" }, { id: "uji-bridge", name: "宇治橋" }],
  };
}

/* The snapshot the edge yields when the conversation ended in a completed
 * search that itself answered a clarification: BOTH artifacts hydrate. */
function historyWithBoth(): ConversationHistorySnapshot {
  return {
    messages: [
      { id: "h-1", role: "user", text: "宇治の近くで探して" },
      { id: "h-2", role: "assistant", text: "どの作品ですか？" },
      { id: "h-3", role: "assistant", text: "2件見つかりました" },
    ],
    pendingClarification: { question: "どの作品ですか？", clarificationId: 7, choices: [{ id: "sat", label: "佐藤" }, { id: "kum", label: "久美子" }] },
    restoredSearchResults: [{ id: "byodo-in", name: "平等院" }, { id: "uji-bridge", name: "宇治橋" }],
  };
}

describe("the reloaded search-results row", () => {
  it("restores selectable spots with zero replay and zero auto-planning", async () => {
    const { readConversationHistory, read } = withHistory(historyWithResults());
    const harness = renderHost({ unseeded: true, gatewayExtra: { readConversationHistory }, gatewayWrap: answeringGateway, answers: [] });
    await flush();
    await flush();
    await vi.waitFor(() => { expect(screen.queryAllByText("平等院").length).toBeGreaterThan(0); });
    expect(visible("平等院").closest("button")?.disabled).not.toBe(true);
    expect(transcriptText()).toContain("2件見つかりました");
    /* ZERO replay: the mount never sent a turn, and nothing planned. */
    expect(harness.workbench.sentMessages).toEqual([]);
    expect(harness.workbench.plannedPointIds).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
    /* The click rides the real candidate lane exactly like a live row. */
    await userEvent.click(visible("平等院"));
    await flush();
    await flush();
    expect(harness.workbench.plannedPointIds.at(-1)).toEqual(["byodo-in"]);
    harness.unmount();
  });

  it("restored chips and restored spots coexist — the same hydration owns both", async () => {
    /* The ordering probe: `restoreClarification` must not make
     * `restoreSearchResults` read its own sibling as a live turn — the
     * restored chips are not a turn the visitor took. */
    const { readConversationHistory } = withHistory(historyWithBoth());
    const harness = renderHost({ unseeded: true, gatewayExtra: { readConversationHistory }, gatewayWrap: answeringGateway, answers: [] });
    await flush();
    await flush();
    await vi.waitFor(() => { expect(screen.queryAllByText("平等院").length).toBeGreaterThan(0); });
    expect(screen.queryAllByText("佐藤").length).toBeGreaterThan(0);
    expect(visible("佐藤").closest("button")?.disabled).not.toBe(true);
    await userEvent.click(visible("平等院"));
    await flush();
    await flush();
    expect(harness.workbench.plannedPointIds.at(-1)).toEqual(["byodo-in"]);
    harness.unmount();
  });

  it("a snapshot without search results renders no spot buttons", async () => {
    const { readConversationHistory } = withHistory({ messages: [{ id: "h-1", role: "assistant", text: "hello" }] });
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory }, gatewayWrap: answeringGateway, answers: [] });
    await flush();
    await flush();
    expect(screen.queryByText("平等院")).toBeNull();
  });

});

describe("the staleness guard", () => {
  it("hydration after a live turn never resurrects the stale spots", async () => {
    /* The visitor already moved BEFORE the snapshot lands: the deferred
     * read resolves only after the live turn started, so the epoch guard
     * is the ONLY thing standing between the visitor and dead buttons. */
    const pending = pendingHistory();
    const harness = renderHost({ unseeded: true, gatewayExtra: { readConversationHistory: pending.readConversationHistory }, gatewayWrap: answeringGateway, answers: [[]] });
    await flush();
    await userEvent.type(composer(), "moved on{enter}");
    await flush();
    await flush();
    pending.resolve(historyWithResults());
    await flush();
    await flush();
    expect(transcriptText()).toContain("2件見つかりました");
    expect(screen.queryByText("平等院")).toBeNull();
    harness.unmount();
  });
});
