/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatResponseDataPart } from "@animichi/contract";
import type { ChatDataPart } from "@animichi/contract";
import { ChatActionsProvider } from "../../../src/features/chat/ChatActions";
import { ConversationList } from "../../../src/features/chat/components/ConversationList";
import type { ConversationListProps } from "../../../src/features/chat/components/ConversationList";
import type { HistoryEntry } from "../../../src/features/chat/use-conversation-history";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { routePartRaw, ujiPoints } from "./_route-fixtures";

afterEach(cleanup);
const dict = chatDictFor("zh");

function renderList(entries: readonly HistoryEntry[], overrides: Partial<ConversationListProps> = {}) {
  return render(
    <ChatActionsProvider actions={{ send: vi.fn(), regenerate: vi.fn() }}>
      <ConversationList entries={entries} messages={[]} dict={dict} status="ready" historyStatus="success" {...overrides} />
    </ChatActionsProvider>,
  );
}

function dataPart(raw: unknown): ChatDataPart {
  return ChatResponseDataPart.parse(raw);
}

function selectionEntry(id: string, content: string, points = ujiPoints()): HistoryEntry {
  return { id, role: "assistant", content, responseData: dataPart({ ...routePartRaw(points), intent: "plan_selected", message: content }) };
}

describe("a historical answer restores its streamed card, not bare text", () => {
  it("renders the plan_selected card of a selection answer with no duplicate message", () => {
    renderList([selectionEntry("picked", "3件を巡る順番です。")]);
    expect(document.querySelector('article[data-intent="plan_selected"]')).toBeTruthy();
    expect(screen.getByRole("list", { name: dict.route.timelineLabel })).toBeTruthy();
    expect(screen.getAllByText("3件を巡る順番です。")).toHaveLength(1);
  });

  it("marks the earlier card inside its own surface, never the newest one", () => {
    const entries = [
      selectionEntry("first", "最初のルートです。"),
      { id: "ask", role: "user", content: "場所を絞って" },
      selectionEntry("latest", "選んだ場所のルートです。", ujiPoints().slice().reverse()),
    ];
    renderList(entries);
    const cards = [...document.querySelectorAll('article[data-intent="plan_selected"]')];
    expect(cards).toHaveLength(2);
    const [older, newer] = cards;
    expect(older?.querySelector(".chat-card__version-badge")).toBeTruthy();
    expect(older?.className).toContain("chat-card--superseded");
    expect(newer?.querySelector(".chat-card__version-badge")).toBeNull();
    expect(newer?.className).not.toContain("chat-card--superseded");
  });

  it("restores a plain text answer without a card as before", () => {
    renderList([{ id: "t", role: "assistant", content: "宇治が舞台です。" }]);
    expect(screen.getByText("宇治が舞台です。")).toBeTruthy();
    expect(document.querySelector(".chat-card")).toBeNull();
  });
});

describe("degraded and legacy history rows keep their scrubbed text", () => {
  it("keeps the partial-selection explanation next to its fallback card", () => {
    const partial = dataPart({
      intent: "plan_multi", success: false, status: "partial",
      message: "同期された作品の一部を組み込めませんでした。Omitted works: 42.",
      data: { itinerary: { ordered_points: [], point_count: 1 } },
    });
    renderList([{ id: "partial", role: "assistant", content: "同期された作品の一部を組み込めませんでした。Omitted works: 42.", responseData: partial }]);
    expect(screen.getByText(/Omitted works: 42\./)).toBeTruthy();
    expect(document.querySelector('[data-fallback="D6"]')).toBeTruthy();
  });

  it("offers no regenerate on a settled historical failure", () => {
    const failed = dataPart({ intent: "plan_multi", success: false, status: "partial", message: "失敗しました", data: { itinerary: { ordered_points: [], point_count: 1 } } });
    renderList([{ id: "failed", role: "assistant", content: "失敗しました", responseData: failed }]);
    expect(document.querySelector('[data-fallback="D6"] button')).toBeNull();
  });

  it("renders a legacy intent-only row as plain text with no incomplete card", () => {
    renderList([{ id: "legacy", role: "assistant", content: "旧形式の回答です。" }]);
    expect(screen.getByText("旧形式の回答です。")).toBeTruthy();
    expect(document.querySelector(".chat-card--incomplete")).toBeNull();
    expect(document.querySelector(".chat-card")).toBeNull();
  });

  it("keeps the scrubbed text of a row whose record is intent metadata only", () => {
    /* Rows written before the widened projection carry the intent and nothing
     * else; the skeleton card they open in the stream is never a settled
     * answer, so the transcript bubble must not ride it. */
    const intentOnly = dataPart({ intent: "plan_route" });
    renderList([{ id: "meta", role: "assistant", content: "2件を巡るルートです。", responseData: intentOnly }]);
    expect(screen.getByText("2件を巡るルートです。")).toBeTruthy();
  });
});

describe("restoration state remains distinct from a fresh conversation", () => {
  it("announces loading without reporting an empty history", () => {
    renderList([], { historyStatus: "loading" });
    expect(screen.getByRole("status").textContent).toContain("正在找回这段会话…");
    expect(screen.queryByText("这段会话还没有可显示的内容。")).toBeNull();
  });

  it("retries a failed read without pretending content has recovered", () => {
    const onRetry = vi.fn();
    renderList([], { historyStatus: "error", onRetry });
    expect(screen.getByRole("alert").textContent).toContain("无法加载之前的对话");
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(onRetry).toHaveBeenCalledExactlyOnceWith();
    expect(screen.queryByText("这段会话还没有可显示的内容。")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("keeps restored content visible if refreshing the history fails", () => {
    renderList([{ id: "t", role: "assistant", content: "恢复好的回答。" }], { historyStatus: "error" });
    expect(screen.getByRole("alert").textContent).toContain("已显示的内容仍可查看");
    expect(screen.getByText("恢复好的回答。")).toBeTruthy();
  });

  it("hides cached entries while the owner disables history", () => {
    renderList([{ id: "t", role: "assistant", content: "缓存的回答。" }], { historyStatus: "idle" });
    expect(screen.queryByText("缓存的回答。")).toBeNull();
  });

  it("shows an explicit empty state only for a completed read", () => {
    renderList([], { historyStatus: "success" });
    expect(screen.getByText("这段会话还没有可显示的内容。")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
