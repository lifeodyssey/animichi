/** @vitest-environment jsdom */
import type { ChatDataPart } from "@animichi/contract";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationList } from "../../../src/features/chat/components/ConversationList";
import { DataPartCard } from "../../../src/features/chat/components/DataPartCard";
import * as dataParts from "../../../src/features/chat/data-parts";
import { chatDictFor } from "../../../src/features/chat/i18n";
import * as spotClusters from "../../../src/features/chat/lib/spot-clusters";
import type { ChatUIMessage } from "../../../src/features/chat/use-chat-session";
import type { HistoryEntry } from "../../../src/features/chat/use-conversation-history";

const DICT = chatDictFor("ja");

function searchPart(turnIndex: number): ChatDataPart {
  const rows = Array.from({ length: 8 }, (_, spotIndex) => ({
    id: `spot-${String(turnIndex)}-${String(spotIndex)}`,
    name: `Spot ${String(turnIndex)}-${String(spotIndex)}`,
    lat: 35.68 + spotIndex * 0.002,
    lng: 139.76 + spotIndex * 0.002,
    city: "Tokyo",
    ep: spotIndex + 1,
  }));
  return {
    intent: "search_nearby",
    status: "ok",
    success: true,
    message: `Turn ${String(turnIndex)} results`,
    data: { results: { title: `Work ${String(turnIndex)}`, rows } },
  };
}

function historyEntries(turns: number): readonly HistoryEntry[] {
  return Array.from({ length: turns }, (_, index) => ({
    id: `h-${String(index)}`,
    role: "assistant" as const,
    content: `Turn ${String(index)} results`,
    operationId: `op-hist-${String(index)}`,
    responseData: searchPart(index),
  }));
}

function streamMessage(text: string): readonly ChatUIMessage[] {
  return [{ id: "op-live", role: "assistant", parts: [{ type: "text", text }] }];
}

afterEach(() => { vi.restoreAllMocks(); });

describe("multi-turn streaming memoization", () => {
  it("causes zero repeat parseChatDataPart, toSearchSpots, searchMapView, or topSpots calls on settled history cards across 20 streaming chunks", () => {
    const parseSpy = vi.spyOn(dataParts, "parseChatDataPart");
    const spotsSpy = vi.spyOn(spotClusters, "toSearchSpots");
    const mapViewSpy = vi.spyOn(spotClusters, "searchMapView");
    const topSpotsSpy = vi.spyOn(spotClusters, "topSpots");
    const entries = historyEntries(5);
    const view = render(
      <ConversationList entries={entries} messages={streamMessage("chunk 0")} dict={DICT} status="streaming" historyStatus="success" />,
    );
    expect(parseSpy).toHaveBeenCalledTimes(5);
    expect(spotsSpy).toHaveBeenCalledTimes(5);
    expect(mapViewSpy).toHaveBeenCalledTimes(5);
    expect(topSpotsSpy).toHaveBeenCalledTimes(5);
    for (let chunk = 1; chunk <= 20; chunk += 1) {
      view.rerender(
        <ConversationList entries={entries} messages={streamMessage(`chunk ${String(chunk)}`)} dict={DICT} status="streaming" historyStatus="success" />,
      );
    }
    expect(parseSpy).toHaveBeenCalledTimes(5);
    expect(spotsSpy).toHaveBeenCalledTimes(5);
    expect(mapViewSpy).toHaveBeenCalledTimes(5);
    expect(topSpotsSpy).toHaveBeenCalledTimes(5);
  });

  it("memoizes parseChatDataPart inside DataPartCard when sibling props change with stable data", () => {
    const parseSpy = vi.spyOn(dataParts, "parseChatDataPart");
    const data = searchPart(0);
    const view = render(<DataPartCard data={data} dict={DICT} superseded={false} pending={false} />);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    view.rerender(<DataPartCard data={data} dict={DICT} superseded={true} pending={false} />);
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });
});
