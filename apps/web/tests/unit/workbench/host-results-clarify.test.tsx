/**
 * @vitest-environment jsdom
 *
 * SUT: the workbench's selectable search-results row and the reloaded
 * clarification chips — the spots a selection answer found render with
 * their names and tapping one plans it through the session's real
 * candidate lane, and the server's open question re-arms after a reload.
 */

import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import type { ConversationHistorySnapshot } from "../../../src/platform/ports";
import { firstOf, flush, renderHost } from "./host-harness";
import { answeringGateway, composer, withHistory } from "./host-history-fixture";

function visible(text: string): HTMLElement {
  const found = screen.queryAllByText(text);
  if (found.length === 0) throw new Error(`missing: ${text}`);
  return firstOf(found);
}

afterEach(cleanup);

const RESULTS: SessionStreamPartV2 = {
  type: "micro_block",
  block: { kind: "SearchResultPoints", points: [{ id: "byodo-in", name: "平等院" }, { id: "uji-bridge", name: "宇治橋" }] },
};

/* The resolved SNAPSHOT shape the gateway answers with — the page-to-
 * snapshot projection is the edge's own lane (proven in history-reader);
 * here the host consumes the snapshot. */
function historyWithPending(id: number | null): ConversationHistorySnapshot {
  const pending = id === null ? {} : {
    pendingClarification: { question: "どの作品ですか？", clarificationId: id, choices: [{ id: "sat", label: "佐藤" }, { id: "kum", label: "久美子" }] },
  };
  return {
    messages: [
      { id: "h-1", role: "user", text: "宇治の聖地を教えて" },
      { id: "h-2", role: "assistant", text: "どの作品ですか？" },
    ],
    ...pending,
  };
}

describe("the search-results row", () => {
  it("the found spots render by name and tapping one plans it into the draft", async () => {
    /* The selection answer carries rows, and the workbench's real point
     * action is the candidate lane: one tap, one plan, the draft lands. */
    const harness = renderHost({ unseeded: true, gatewayWrap: answeringGateway, answers: [[RESULTS]] });
    await flush();
    await userEvent.type(composer(), "宇治で選んだ{enter}");
    await flush();
    await flush();
    await vi.waitFor(() => { expect(screen.queryAllByText("平等院").length).toBeGreaterThan(0); });
    await userEvent.click(visible("平等院"));
    await flush();
    await flush();
    expect(harness.workbench.plannedPointIds.at(-1)).toEqual(["byodo-in"]);
    harness.unmount();
  });
});

describe("the reloaded clarification chips", () => {
  it("the server's open question re-arms clickable chips after a reload", async () => {
    const { readConversationHistory } = withHistory(historyWithPending(7));
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory }, gatewayWrap: answeringGateway, answers: [] });
    await flush();
    await flush();
    await vi.waitFor(() => { expect(screen.queryAllByText("佐藤").length).toBeGreaterThan(0); });
    expect(visible("佐藤").closest("button")?.disabled).not.toBe(true);
  });

  it("a null verdict renders the question read-only with zero chips", async () => {
    const { readConversationHistory } = withHistory(historyWithPending(null));
    renderHost({ unseeded: true, gatewayExtra: { readConversationHistory }, gatewayWrap: answeringGateway, answers: [] });
    await flush();
    await flush();
    expect(screen.queryByText("佐藤")).toBeNull();
    expect(screen.queryByText("久美子")).toBeNull();
  });
});
