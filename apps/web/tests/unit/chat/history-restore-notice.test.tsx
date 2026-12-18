/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatActionsProvider } from "../../../src/features/chat/ChatActions";
import { ConversationList } from "../../../src/features/chat/components/ConversationList";
import { HistoryRestoreNotice } from "../../../src/features/chat/components/HistoryRestoreNotice";
import type { ConversationListProps } from "../../../src/features/chat/components/ConversationList";
import type { HistoryEntry } from "../../../src/features/chat/use-conversation-history";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { historyReplayCopy } from "../../../src/features/chat/history-replay-copy";

afterEach(cleanup);
const dict = chatDictFor("ja");
const copy = historyReplayCopy("ja");

function renderList(entries: readonly HistoryEntry[] | undefined, overrides: Partial<ConversationListProps> = {}) {
  return render(
    <ChatActionsProvider actions={{ send: vi.fn(), regenerate: vi.fn() }}>
      <ConversationList entries={entries} messages={[]} dict={dict} status="ready" historyStatus="success" {...overrides} />
    </ChatActionsProvider>,
  );
}

const SAVED: readonly HistoryEntry[] = [{ id: "h1", role: "assistant", content: "前の回答" }];

describe("the restore notice beside rows the transcript already has", () => {
  it("says the conversation is being UPDATED, with no skeleton, while entries reload", () => {
    renderList(SAVED, { historyStatus: "loading" });
    expect(screen.getByText(copy.refreshing)).toBeTruthy();
    expect(screen.queryByText(copy.loading)).toBeNull();
    expect(document.querySelector("[aria-hidden='true'] .bg-primary-soft")).toBeNull();
  });

  it("tells a failed refresh apart from a failed first read, without a hint", () => {
    renderList(SAVED, { historyStatus: "error" });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(copy.refreshFailed);
    expect(alert.textContent).not.toContain(copy.failedHint);
    expect(screen.getByText("前の回答")).toBeTruthy();
  });

  it("announces a failed first read of an unknown conversation without inventing rows", () => {
    renderList(undefined, { historyStatus: "error" });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(dict.historyError);
    expect(alert.textContent).toContain(copy.failedHint);
  });

  it("shows the bare loading note and skeleton before a first read answers", () => {
    renderList(undefined, { historyStatus: "loading" });
    expect(screen.getByText(copy.loading)).toBeTruthy();
    expect(document.querySelector("[aria-hidden='true']")).toBeTruthy();
  });
});

describe("the notice itself", () => {
  it("says nothing while the read is fine or idle", () => {
    const { container } = render(<HistoryRestoreNotice dict={dict} status="success" hasEntries={false} />);
    expect(container.innerHTML).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("fires the retry callback the host gave it", () => {
    const retry = vi.fn();
    render(<HistoryRestoreNotice dict={dict} status="error" hasEntries={false} onRetry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: copy.retry }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("aligns the borderless retry flush left with the copy above it, no horizontal inset", () => {
    render(<HistoryRestoreNotice dict={dict} status="error" hasEntries={false} onRetry={vi.fn()} />);
    expect(screen.getByRole("button", { name: copy.retry }).className).toContain("[padding:8px_0]!");
  });
});
