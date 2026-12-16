/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { CHAT_URL, conversationMessagesHandler } from "../../msw/chat-handlers";
import { sseResponse } from "../../msw/chat-sse";
import { proseOperationWatch, routeOperationWatch } from "./_route-watch";
import type { RoutePointSpec } from "./_route-watch";
import { chatSearch, renderChatPage, renderChatPageProduction } from "./_chat-page";
import { setLanguages } from "../_i18n";
import type { HistoryRowFixture } from "../../msw/chat-handlers";

const UJI: readonly RoutePointSpec[] = [
  { id: "a", name: "宇治橋", lat: 34.891, lng: 135.807 },
  { id: "b", name: "京阪宇治駅", lat: 34.911, lng: 135.806 },
  { id: "c", name: "宇治神社", lat: 34.9, lng: 135.81 },
];

function responseData(intent: string, message: string, points = UJI): Record<string, unknown> {
  return {
    intent, success: true, status: "ok", message,
    data: { itinerary: { ordered_points: points.map((point) => ({ id: point.id, name: point.name, lat: point.lat, lng: point.lng, screenshot_url: "", episode: -1 })), point_count: points.length } },
  };
}

function userRow(content: string, operationId?: string): HistoryRowFixture {
  return { role: "user", content, ...(operationId === undefined ? {} : { operation_id: operationId }) };
}

function answerRow(content: string, data: Record<string, unknown>, operationId?: string): HistoryRowFixture {
  return { role: "assistant", content, response_data: data, ...(operationId === undefined ? {} : { operation_id: operationId }) };
}

function useStreamReplay(response: () => Promise<Response>) {
  server.use(http.get(/\/stream(?:\?.*)?$/u, () => response()));
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

function cardMessages(): string[] {
  return [...document.querySelectorAll(".chat-card__message")].map((element) => element.textContent);
}

function userBubbles(): string[] {
  return [...document.querySelectorAll(".chat-message--user p")].map((element) => element.textContent);
}

async function restored(message: string, timeout = 10_000): Promise<void> {
  await waitFor(() => { expect(screen.queryAllByText(message).length).toBeGreaterThan(0); }, { timeout });
}

describe("a deterministic selection followed by a restored model snapshot", () => {
  it("marks the selection's older route card as the previous version exactly once", async () => {
    const native = await routeOperationWatch("op-model", "模型ルート", UJI);
    onTestFinished(native.close);
    useStreamReplay(native.response);
    server.use(conversationMessagesHandler("session-native", [
      answerRow("選んだ場所のルート", responseData("plan_selected", "選んだ場所のルート")),
      userRow("ルートを組んで", "op-model"),
    ]));
    renderChatPage(chatSearch({ session: "session-native" }));
    await restored("模型ルート");
    const selectionCard = document.querySelector('article[data-intent="plan_selected"]');
    const modelCard = document.querySelector('article[data-intent="plan_route"]');
    expect(selectionCard?.querySelector(".chat-card__version-badge")).toBeTruthy();
    expect(modelCard?.querySelector(".chat-card__version-badge")).toBeNull();
    expect(document.querySelectorAll(".chat-card__version-badge")).toHaveLength(1);
    expect(screen.getAllByText("模型ルート")).toHaveLength(1);
  }, 30_000);
});

describe("a model route followed by a deterministic selection, restored", () => {
  it("keeps the session's true order: the model answer before the selection", async () => {
    const native = await routeOperationWatch("op-model", "最初のルート", UJI);
    onTestFinished(native.close);
    useStreamReplay(native.response);
    server.use(conversationMessagesHandler("session-native", [
      userRow("ルートを組んで", "op-model"),
      answerRow("最初のルート", responseData("plan_route", "最初のルート"), "op-model"),
      answerRow("選んだ場所のルート", responseData("plan_selected", "選んだ場所のルート")),
    ]));
    renderChatPage(chatSearch({ session: "session-native" }));
    await restored("選んだ場所のルート");
    await waitFor(() => { expect(document.querySelectorAll('article[data-intent="plan_route"]').length).toBe(1); }, { timeout: 10_000 });
    expect(cardMessages().length).toBeGreaterThanOrEqual(2);
    expect(cardMessages().indexOf("最初のルート")).toBeLessThan(cardMessages().indexOf("選んだ場所のルート"));
    const selectionCard = document.querySelector('article[data-intent="plan_selected"]');
    const modelCard = document.querySelector('article[data-intent="plan_route"]');
    expect(modelCard?.querySelector(".chat-card__version-badge")).toBeTruthy();
    expect(selectionCard?.querySelector(".chat-card__version-badge")).toBeNull();
  }, 30_000);
});

describe("a follow-up question after the restored snapshot", () => {
  it("shows the original route exactly once when a new operation answers", async () => {
    const restoredWatch = await routeOperationWatch("op-model", "最初のルート", UJI);
    onTestFinished(restoredWatch.close);
    useStreamReplay(restoredWatch.response);
    server.use(conversationMessagesHandler("session-native", [
      userRow("Route", "op-model"),
      answerRow("最初のルート", responseData("plan_route", "最初のルート"), "op-model"),
    ]));
    renderChatPage(chatSearch({ session: "session-native" }));
    await restored("最初のルート");
    expect(document.querySelectorAll('article[data-intent="plan_route"]')).toHaveLength(1);
    expect(userBubbles()).toEqual(["Route"]);

    const followUp = await proseOperationWatch("op-followup", "追加の回答です");
    onTestFinished(followUp.close);
    const posts: Request[] = [];
    server.use(http.post(CHAT_URL, async ({ request }) => {
      posts.push(request.clone());
      const response = await followUp.response();
      return new Response(response.body, { status: 200, headers: { ...Object.fromEntries(response.headers.entries()), "x-operation-id": "op-followup" } });
    }));
    const composer = screen.getByRole("textbox");
    fireEvent.change(composer, { target: { value: "Hello" } });
    fireEvent.submit(composer);
    await waitFor(() => { expect(posts.length).toBe(1); }, { timeout: 10_000 });
    await waitFor(() => { expect(screen.queryAllByText("追加の回答です").length).toBeGreaterThan(0); }, { timeout: 10_000 });
    expect(userBubbles()).toEqual(["Route", "Hello"]);
    expect(document.querySelectorAll('article[data-intent="plan_route"]')).toHaveLength(1);
    expect(screen.queryAllByText("最初のルート")).toHaveLength(1);
  }, 40_000);
});

describe("a settled historical failure card offers no live retry", () => {
  it("renders the partial explanation without a regenerate path that posts to the chat endpoint", async () => {
    const posts: string[] = [];
    server.use(http.post(CHAT_URL, () => { posts.push("post"); return sseResponse("data: {\"type\":\"error\",\"errorText\":\"unused\"}\n\n"); }));
    const partial = { intent: "plan_multi", success: false, status: "partial", message: "一部の作品を組み込めませんでした。Omitted works: 42.", data: { itinerary: { ordered_points: [], point_count: 1 } } };
    server.use(conversationMessagesHandler("session-native", [
      userRow("全部回りたい", "op-multi"),
      answerRow("一部の作品を組み込めませんでした。Omitted works: 42.", partial, "op-multi"),
    ]));
    server.use(http.get(/\/stream(?:\?.*)?$/u, () => new HttpResponse(null, { status: 404 })));
    renderChatPage(chatSearch({ session: "session-native" }));
    await restored("一部の作品を組み込めませんでした。Omitted works: 42.");
    expect(screen.getByText(/Omitted works: 42\./)).toBeTruthy();
    const fallback = document.querySelector('[data-fallback="D6"]');
    expect(fallback).toBeTruthy();
    expect(fallback?.querySelector("button")).toBeNull();
    expect(posts).toEqual([]);
  }, 30_000);
});

describe("a restored snapshot under persistent revision drift", () => {
  it("never re-reads history a second time: the read stays inside the drift budget", async () => {
    const native = await proseOperationWatch("op-model", "模型の回答");
    onTestFinished(native.close);
    useStreamReplay(native.response);
    const reads: string[] = [];
    server.use(http.get(/\/v1\/conversations\/session-native\/messages/, ({ request }) => {
      const offset = new URL(request.url).searchParams.get("offset") ?? "0";
      reads.push(offset);
      const revision = offset === "0" ? 100 : 200;
      const row = { ...userRow("Route", "op-model"), response_data: null, created_at: "2026-08-01T00:00:00Z" };
      return HttpResponse.json({
        messages: offset === "0" ? [row] : [],
        revision, next_offset: offset === "0" ? 100 : null,
      });
    }));
    renderChatPageProduction(chatSearch({ session: "session-native" }));
    await restored("模型の回答");
    await waitFor(() => { expect(screen.getByRole("alert")).toBeTruthy(); }, { timeout: 10_000 });
    expect(reads).toEqual(["0", "100", "0", "100", "0", "100"]);
  }, 30_000);
});
