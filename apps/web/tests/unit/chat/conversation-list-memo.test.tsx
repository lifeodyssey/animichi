/**
 * @vitest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatUIMessage } from "../../../src/features/chat/use-chat-session";
import type { HistoryEntry } from "../../../src/features/chat/use-conversation-history";
import { chatDictFor } from "../../../src/features/chat/i18n";

const dataCardRenders = vi.fn();

vi.mock("../../../src/features/chat/components/DataPartCard", async () => {
  const actual = await vi.importActual<typeof import("../../../src/features/chat/components/DataPartCard")>(
    "../../../src/features/chat/components/DataPartCard",
  );
  return {
    DataPartCard: (props: Parameters<typeof actual.DataPartCard>[0]) => {
      dataCardRenders(props.data);
      return actual.DataPartCard(props);
    },
  };
});

import { ConversationList } from "../../../src/features/chat/components/ConversationList";

const ja = chatDictFor("ja");

const HISTORY_DATA = {
  intent: "general_qa" as const,
  success: true as const,
  status: "ok" as const,
  message: "宇治は京アニ作品の聖地です。",
  data: {},
};

const HISTORY_ENTRIES: readonly HistoryEntry[] = [
  { role: "user", content: "宇治について教えて", operationId: "op-1" },
  { role: "assistant", content: HISTORY_DATA.message, responseData: HISTORY_DATA, operationId: "op-1" },
];

function streamMessage(text: string): ChatUIMessage {
  return { id: "op-2", role: "assistant", parts: [{ type: "text", text }] as ChatUIMessage["parts"] };
}

describe("ConversationList memoization during streaming", () => {
  it("keeps historical rows stable while streaming tokens arrive and status changes", () => {
    dataCardRenders.mockClear();
    const { rerender } = render(
      <ConversationList entries={HISTORY_ENTRIES} messages={[streamMessage("こ")]} dict={ja} status="streaming" historyStatus="success" pendingClarificationId={null} />,
    );
    expect(dataCardRenders).toHaveBeenCalledTimes(1);

    for (const chunk of ["こん", "こんに", "こんにちは"]) {
      rerender(
        <ConversationList entries={HISTORY_ENTRIES} messages={[streamMessage(chunk)]} dict={ja} status="streaming" historyStatus="success" pendingClarificationId={null} />,
      );
    }
    rerender(
      <ConversationList entries={HISTORY_ENTRIES} messages={[streamMessage("こんにちは！")]} dict={ja} status="ready" historyStatus="success" pendingClarificationId={null} />,
    );

    expect(screen.getByText("こんにちは！")).toBeTruthy();
    expect(dataCardRenders).toHaveBeenCalledTimes(1);
  });

  it("re-renders a historical row when its clarify authority changes", () => {
    dataCardRenders.mockClear();
    const { rerender } = render(
      <ConversationList entries={HISTORY_ENTRIES} messages={[streamMessage("応答中")]} dict={ja} status="streaming" historyStatus="success" pendingClarificationId={10} />,
    );
    expect(dataCardRenders).toHaveBeenCalledTimes(1);

    rerender(
      <ConversationList entries={HISTORY_ENTRIES} messages={[streamMessage("応答中")]} dict={ja} status="streaming" historyStatus="success" pendingClarificationId={null} />,
    );
    expect(dataCardRenders).toHaveBeenCalledTimes(2);
  });
});
