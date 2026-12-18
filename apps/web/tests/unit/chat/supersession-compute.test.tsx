/** @vitest-environment jsdom */
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatActionsProvider } from "../../../src/features/chat/ChatActions";
import { ConversationList } from "../../../src/features/chat/components/ConversationList";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { supersededFlags } from "../../../src/features/chat/lib/supersession";
import { parsedPart, routePartRaw, ujiPoints } from "./_route-fixtures";
import type { HistoryEntry } from "../../../src/features/chat/use-conversation-history";

vi.mock("../../../src/features/chat/lib/supersession", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../src/features/chat/lib/supersession")>();
  return { ...original, supersededFlags: vi.fn(original.supersededFlags) };
});

const ja = chatDictFor("ja");
const flagsSpy = vi.mocked(supersededFlags);

function routeEntry(id: string, content: string, reversed = false): HistoryEntry {
  const points = reversed ? [...ujiPoints()].reverse() : ujiPoints();
  const part = parsedPart({ ...routePartRaw(points), message: content });
  return { id, role: "assistant", content: part.message ?? content, responseData: part };
}

function renderList(entries: readonly HistoryEntry[]) {
  return render(<ChatActionsProvider actions={{ send: vi.fn(), regenerate: vi.fn() }}>
    <ConversationList entries={entries} messages={[]} dict={ja} status="ready" historyStatus="success" />
  </ChatActionsProvider>);
}

afterEach(() => { flagsSpy.mockClear(); document.body.innerHTML = ""; });

describe("the previous-version rule's compute budget", () => {
  it("computes the merged supersession exactly once when the list changes", () => {
    const view = renderList([]);
    const mounted = flagsSpy.mock.calls.length;
    expect(mounted).toBe(1);
    view.rerender(<ChatActionsProvider actions={{ send: vi.fn(), regenerate: vi.fn() }}>
      <ConversationList entries={[routeEntry("h1", "宇治の聖地")]} messages={[]} dict={ja} status="ready" historyStatus="success" />
    </ChatActionsProvider>);
    expect(flagsSpy.mock.calls.length - mounted).toBe(1);
  });
});
