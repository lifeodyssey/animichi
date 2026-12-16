/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatResponseDataPart } from "@animichi/contract";
import type { ChatDataPart } from "@animichi/contract";
import { ChatActionsProvider } from "../../../src/features/chat/ChatActions";
import { HistoryList } from "../../../src/features/chat/components/HistoryList";
import type { HistoryEntry } from "../../../src/features/chat/use-conversation-history";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { routePartRaw, ujiPoints } from "./_route-fixtures";

afterEach(cleanup);
const dict = chatDictFor("ja");

function renderHistory(entries: readonly HistoryEntry[]) {
  return render(
    <ChatActionsProvider actions={{ send: vi.fn(), regenerate: vi.fn() }}>
      <HistoryList entries={entries} dict={dict} />
    </ChatActionsProvider>,
  );
}

function dataPart(raw: unknown): ChatDataPart {
  return ChatResponseDataPart.parse(raw);
}

function routeEntry(id: string, content: string, points = ujiPoints()): HistoryEntry {
  return { id, role: "assistant", content, responseData: dataPart({ ...routePartRaw(points), message: content }) };
}

describe("a historical answer restores its streamed card, not bare text", () => {
  it("renders the route card of a plan_selected answer with no duplicate message", () => {
    renderHistory([routeEntry("picked", "3件を巡る順番です。")]);
    const card = document.querySelector('article[data-intent="plan_route"], .chat-card[data-intent]');
    expect(card).toBeTruthy();
    expect(screen.getByRole("list", { name: dict.route.timelineLabel })).toBeTruthy();
    expect(screen.getAllByText("3件を巡る順番です。")).toHaveLength(1);
  });

  it("marks every earlier card of the route document as a previous version", () => {
    const entries = [
      routeEntry("first", "最初のルートです。"),
      { id: "ask", role: "user", content: "場所を絞って" },
      routeEntry("latest", "選んだ場所のルートです。", ujiPoints().slice().reverse()),
    ];
    renderHistory(entries);
    const badges = [...document.querySelectorAll(".chat-card__version-badge")];
    expect(badges).toHaveLength(1);
    expect(document.querySelector(".chat-card--superseded")).toBeTruthy();
  });

  it("restores a plain text answer without a card as before", () => {
    renderHistory([{ id: "t", role: "assistant", content: "宇治が舞台です。" }]);
    expect(screen.getByText("宇治が舞台です。")).toBeTruthy();
    expect(document.querySelector(".chat-card")).toBeNull();
  });
});
