/** @vitest-environment jsdom */
import { render, screen, waitFor } from "@testing-library/react";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http } from "msw";
import type { Entry } from "@earendil-works/pi-agent-core/harness/session";
import { selectionEntryData } from "../../../../../packages/agent/src/selection";
import { selectionResult } from "../../../../../packages/agent/src/selection-outcome";
import { selectionStream } from "../../../../../workers/api/src/agent/views/selection-stream";
import { historyAnswers } from "../../../../../workers/api/src/agent/views/history-record";
import { SecretScrub } from "../../../../../workers/api/src/agent/egress/secret-scrub";
import { server } from "../../msw/node";
import { CHAT_URL } from "../../msw/chat-handlers";
import { makeQueryClient } from "../../../src/api/query-client";
import { ChatActionsProvider } from "../../../src/features/chat/ChatActions";
import { useChatSession } from "../../../src/features/chat/use-chat-session";
import { useConversationHistory } from "../../../src/features/chat/use-conversation-history";
import { ConversationList } from "../../../src/features/chat/components/ConversationList";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { setLanguages } from "../_i18n";

/**
 * SUT: the one conversation list fed by the production query client. A
 * committed deterministic selection is ONE commitment: its settled stream
 * card and its transcript row merge by the entry identity both projections
 * carry, so a refocus re-read never renders the same selection twice — while
 * two genuinely repeated selections stay two.
 */

const ROWS = [
  { id: "uji-bridge", name: "宇治橋", lat: 34.893, lng: 135.8077, screenshot_url: "", episode: -1 },
  { id: "keihan-uji", name: "京阪宇治駅", lat: 34.8945, lng: 135.8079, screenshot_url: "", episode: -1 },
  { id: "uji-shrine", name: "宇治神社", lat: 34.9, lng: 135.81, screenshot_url: "", episode: -1 },
];

function points() {
  return ROWS.map((row) => ({ id: row.id, name: row.name, bangumi_id: "123", screenshot_url: "", latitude: row.lat, longitude: row.lng }));
}

function committedSelection(): { entry: Entry; result: ReturnType<typeof selectionResult> } {
  const result = selectionResult({ of: "points", pointIds: ROWS.map((row) => row.id), origin: null, locale: "ja" }, {
    step: "plan_selected", status: "ok", clarificationId: null,
    rows: points(), itinerary: { ordered_points: points(), point_count: 3, timed_itinerary: { stops: [], legs: [], total_minutes: 25, total_distance_m: 1800 } },
  });
  const entry: Entry = { id: "picked-entry", parentId: null, seq: 1, timestamp: 0, type: "custom", customType: "animichi.selection", data: selectionEntryData("request-key", result) };
  return { entry, result };
}

function useBackend(selection: { entry: Entry; result: ReturnType<typeof selectionResult> }): { reads: string[] } {
  const row = historyAnswers([selection.entry], new Map(), new SecretScrub()).get(selection.entry);
  const rows: Record<string, unknown>[] = [];
  const reads: string[] = [];
  server.use(http.post(CHAT_URL, async ({ request }) => {
    const body = (await request.clone().json()) as { selected_point_ids?: unknown };
    if (body.selected_point_ids === undefined) return new Response(null, { status: 500 });
    rows.splice(0, rows.length, { ...row });
    return selectionStream(selection.entry.id, selection.result, "session-dedupe");
  }));
  server.use(http.get(/\/v1\/conversations\/session-dedupe\/messages/, ({ request }) => {
    reads.push(request.url);
    return Response.json({ messages: rows, revision: rows.length, next_offset: null });
  }));
  return { reads };
}

function Probe() {
  const chat = useChatSession(CHAT_URL, "session-dedupe");
  const history = useConversationHistory(CHAT_URL, "session-dedupe");
  return <ChatActionsProvider actions={{ send: vi.fn(), regenerate: vi.fn() }}>
    <ConversationList entries={history.entries} messages={chat.messages} dict={chatDictFor("ja")} status={chat.status} historyStatus={history.status} />
    <button type="button" data-testid="pick" onClick={() => { chat.sendSelectedPoints({ selected_point_ids: ROWS.map((row) => row.id) }); }}>pick</button>
  </ChatActionsProvider>;
}

function selectionCards() {
  return document.querySelectorAll('article[data-intent="plan_selected"]');
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { focusManager.setFocused(undefined); document.body.innerHTML = ""; });

describe("a committed selection after the transcript re-reads", () => {
  it("renders exactly one card, merged into its transcript position", async () => {
    const { reads } = useBackend(committedSelection());
    const client = makeQueryClient();
    render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
    await waitFor(() => { expect(screen.queryByTestId("pick")).toBeTruthy(); });
    act(() => { screen.getByTestId("pick").click(); });
    await waitFor(() => { expect(selectionCards()).toHaveLength(1); }, { timeout: 10_000 });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.advanceTimersByTime(31_000);
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await act(async () => { await Promise.resolve(); });
    vi.useRealTimers();
    await waitFor(() => { expect(reads.length).toBeGreaterThanOrEqual(2); }, { timeout: 10_000 });
    expect(screen.queryByText(/再読み込み|読み込めませんでした/u)).toBeNull();
    expect(selectionCards()).toHaveLength(1);
    const card = document.querySelector('article[data-intent="plan_selected"]');
    expect(card?.closest(".chat-message")?.nextElementSibling).toBeNull();
  }, 30_000);
});
