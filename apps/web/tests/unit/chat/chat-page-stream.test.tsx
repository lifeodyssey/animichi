/**
 * @vitest-environment jsdom
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { setLanguages } from "../_i18n";
import { server } from "../../msw/node";
import { answeredWith, droppedMidway, neverArrived, scriptedChat } from "../../msw/scripted-chat";
import { chatStreamHandler, chatStreamRetryHandler } from "../../msw/chat-handlers";
import { chatSearch, renderChatPage } from "./_chat-page";
import { ask, askedBubbles, press } from "./retry-journey";
import { applyCpuContentionBudget } from "./cpu-contention-budget";

applyCpuContentionBudget();

const ja = chatDictFor("ja");
const QUESTION = "ユーフォ", ANSWER = "宇治の聖地を2件、徒歩ルートにまとめました。";
const answered = answeredWith(ANSWER, "op-stream");

beforeEach(() => {
  setLanguages(["ja"]);
});

function sendText(text: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: ja.send }));
}

describe("send flow over the recorded search stream", () => {
  it("renders the user bubble, tool step badges and the final route card", async () => {
    server.use(chatStreamHandler("search"));
    renderChatPage();
    sendText("ユーフォ");
    expect(await screen.findByText("ユーフォ", { selector: ".chat-message--user .chat-bubble" })).toBeTruthy();
    await screen.findByText("宇治の聖地を2件、徒歩ルートにまとめました。");
    for (const tool of ["resolve_anime", "search_bangumi", "plan_route"]) {
      const badge = document.querySelector(`.chat-step[data-tool="${tool}"]`);
      expect(badge?.getAttribute("data-status")).toBe("done");
      expect(badge?.textContent).not.toBe(tool);
    }
    expect(screen.getByText("宇治橋")).toBeTruthy();
    const card = document.querySelector('[data-intent="plan_route"]');
    expect(card?.classList.contains("chat-card--skeleton")).toBe(false);
  });

  it("reconciles the intent-first frame into a single card (same-ID overwrite)", async () => {
    server.use(chatStreamHandler("search"));
    renderChatPage();
    sendText("ユーフォ");
    await screen.findByText("宇治の聖地を2件、徒歩ルートにまとめました。");
    expect(document.querySelectorAll('[data-intent="plan_route"]')).toHaveLength(1);
  });
});

describe("mid-turn ModelRetry over the stream", () => {
  it("never leaves an error step behind on a turn that ultimately succeeds", async () => {
    server.use(chatStreamRetryHandler());
    renderChatPage();
    sendText("ユーフォ");
    await screen.findByText("宇治の聖地を2件、徒歩ルートにまとめました。");
    const steps = [...document.querySelectorAll('.chat-step[data-tool="search_bangumi"]')];
    expect(steps.map((step) => step.getAttribute("data-status"))).toEqual(["retried", "done"]);
    expect(document.querySelector('.chat-step[data-status="error"]')).toBeNull();
  });
});

describe("B4 settled footprint", () => {
  it("collapses the completed pipeline into an expandable footprint row", async () => {
    server.use(chatStreamHandler("search"));
    renderChatPage();
    sendText("ユーフォ");
    await screen.findByText("宇治の聖地を2件、徒歩ルートにまとめました。");
    await waitFor(() => {
      expect(document.querySelector(".chat-settled")).toBeTruthy();
    });
    expect(screen.getAllByText(ja.footprintDetails, { exact: false }).length).toBeGreaterThan(0);
  });
});

describe("A1 entry doors", () => {
  it("sends the entry door's prompt as a user message on click", async () => {
    server.use(chatStreamHandler("clarify"));
    renderChatPage();
    const door = await screen.findByRole("button", { name: ja.entryAnimePrompt });
    fireEvent.click(door);
    await screen.findByText("どの作品でしょうか？");
    expect(screen.getAllByText(ja.entryAnimePrompt).length).toBeGreaterThan(0);
  });
});

describe("A2 query entry", () => {
  it("auto-sends ?q= as an optimistic user bubble without retyping", async () => {
    server.use(chatStreamHandler("clarify"));
    renderChatPage(chatSearch({ q: "ハルヒ" }));
    expect(await screen.findByText("ハルヒ", { selector: ".chat-message--user .chat-bubble" })).toBeTruthy();
    await screen.findByText("どの作品でしょうか？");
    expect(screen.getByText("115908")).toBeTruthy();
  });
});

describe("malformed data-part frames", () => {
  it("rejects a malformed same-ID final frame instead of overwriting the valid intent frame", async () => {
    server.use(chatStreamHandler("search", { malformedFinal: true }));
    renderChatPage();
    sendText("ユーフォ");
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeTruthy();
    });
    expect(document.querySelector('[data-intent="plan_route"]')).toBeNull();
    expect(document.querySelector(".chat-card--incomplete")).toBeTruthy();
  });
});

describe("stream error", () => {
  it("surfaces the recorded error stream as the banner state", async () => {
    server.use(chatStreamHandler("error"));
    renderChatPage();
    sendText("こんにちは");
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeTruthy();
    });
  });

  it("retries a turn that never arrived under its own key instead of leaving a partial message", async () => {
    /* A network error before the host answered never opens an operation, so
     * the retry re-sends the SAME turn key — the host runs it once however
     * many times the wire carried it — rather than asking anew. */
    const { posts } = scriptedChat([neverArrived, answered]);
    renderChatPage();
    ask(QUESTION);
    /* The failure shows BEFORE the retry, and is gone once the retry lands. */
    await waitFor(() => { expect(screen.queryByRole("alert")).toBeTruthy(); });
    await press(ja.errorStates.d4Retry);
    await screen.findByText(ANSWER);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(posts).toHaveLength(2);
    expect(posts[1]?.turn).toBe(posts[0]?.turn);
    expect(askedBubbles()).toEqual([QUESTION]);
  });

  it("recovers a dropped stream that already had an operation by reading it back over GET", async () => {
    /* The host TOOK this turn — `droppedMidway` answers with operation
     * identity before the wire dies — so the retry cannot post again: it
     * reads the operation's stream back, the second POST never exists. */
    const { posts, reads } = scriptedChat([droppedMidway("op-stream")], (sessionId) =>
      answered(sessionId));
    renderChatPage();
    ask(QUESTION);
    await waitFor(() => { expect(screen.queryByRole("alert")).toBeTruthy(); });
    await press(ja.errorStates.d4Retry);
    await screen.findByText(ANSWER);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(posts).toHaveLength(1);
    expect(reads.length).toBeGreaterThanOrEqual(1);
    expect(askedBubbles()).toEqual([QUESTION]);
  });
});
