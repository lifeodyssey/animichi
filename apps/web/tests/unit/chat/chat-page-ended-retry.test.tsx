/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { resetGeoPlatform, setGeoPlatform } from "../../../src/platform/geo";
import { answeredWith, endedWith, droppedMidway, neverArrived, refusedWith, savedQuestion, scriptedChat, SCRIPTED_SESSION } from "../../msw/scripted-chat";
import { server } from "../../msw/node";
import { setLanguages } from "../_i18n";
import { chatSearch, renderChatPage } from "./_chat-page";
import { ask, askedBubbles, draft, press } from "./retry-journey";
import { applyCpuContentionBudget } from "./cpu-contention-budget";

// SUT: "Try again" on a question the host did take. One it has ended is asked
// again under a new key; one it may still be answering is only read.

applyCpuContentionBudget();

const ja = chatDictFor("ja"), states = ja.errorStates;
const QUESTION = "ユーフォの聖地", ANSWER = "宇治をめぐる一日です。";
const answered = answeredWith(ANSWER, "op-2");

beforeEach(() => { setLanguages(["ja"]); sessionStorage.clear(); });

describe("a question the host has ended", () => {
  it.each([
    ["a timeout", endedWith("deadline_exceeded", "op-1"), states.d5Retry],
    ["a failure", endedWith("internal_error", "op-1"), states.d18Retry],
    ["a cancellation", endedWith("cancelled", "op-1"), states.d18Retry],
    ["a key the host has voided", refusedWith(403, "operation_refused"), states.d18Retry],
  ] as const)("is asked again under a new key after %s", async (_ending, ended, retry) => {
    const { posts, reads } = scriptedChat([ended, answered]);
    renderChatPage();
    ask(QUESTION);
    await press(retry);
    await screen.findByText(ANSWER);
    expect(posts.map((post) => post.text)).toEqual([QUESTION, QUESTION]);
    expect(posts[1]?.turn).not.toBe(posts[0]?.turn);
    expect(posts[1]?.session).toBe(posts[0]?.session);
    expect(reads).toEqual([]);
    expect(askedBubbles()).toEqual([QUESTION]);
    expect(draft()).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is asked once however fast the button is pressed", async () => {
    const { posts } = scriptedChat([endedWith("deadline_exceeded", "op-1"), answered, answered]);
    renderChatPage();
    ask(QUESTION);
    const retry = await screen.findByRole("button", { name: states.d5Retry });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await screen.findByText(ANSWER);
    expect(posts).toHaveLength(2);
  });

  it("keeps the place the visitor is leaving from", async () => {
    setGeoPlatform({ requestPermission: () => Promise.resolve({ status: "granted", lat: 34.89, lng: 135.8 }) });
    onTestFinished(resetGeoPlatform);
    const { posts } = scriptedChat([endedWith("deadline_exceeded", "op-1"), answered]);
    renderChatPage();
    ask("君の名は。のルートを組んで");
    await press(ja.departure.hereChip);
    await press(ja.location.allow);
    await press(states.d5Retry);
    await screen.findByText(ANSWER);
    expect(posts.map((post) => post.origin)).toEqual([[34.89, 135.8], [34.89, 135.8]]);
  });
});

describe("the key an ended question is asked again under", () => {
  it("is the same on every page that shows the ending", async () => {
    const asking = scriptedChat([endedWith("deadline_exceeded", "op-1"), answered]);
    renderChatPage();
    ask(QUESTION);
    await press(states.d5Retry);
    await screen.findByText(ANSWER);
    cleanup();
    const otherTab = scriptedChat([answered], endedWith("deadline_exceeded", "op-1"));
    savedQuestion(QUESTION, "op-1");
    renderChatPage(chatSearch({ session: SCRIPTED_SESSION }));
    await waitFor(() => { expect(askedBubbles()).toEqual([QUESTION]); });
    await press(states.d5Retry);
    await screen.findByText(ANSWER);
    expect(otherTab.posts[0]?.turn).toBe(asking.posts[1]?.turn);
  });

  it.each([
    ["ended", endedWith("deadline_exceeded", "op-1"), endedWith("deadline_exceeded", "op-2"), states.d5Retry],
    ["voided", refusedWith(403, "operation_refused"), refusedWith(403, "operation_refused"), states.d18Retry],
  ] as const)("is never one the host has %s", async (_ending, first, second, retry) => {
    const { posts } = scriptedChat([first, second, second, answered]);
    renderChatPage();
    ask(QUESTION);
    await press(retry);
    await waitFor(() => { expect(posts).toHaveLength(2); });
    await press(retry);
    await waitFor(() => { expect(posts).toHaveLength(3); });
    expect(new Set(posts.map((post) => post.turn)).size).toBe(3);
  });

  it("owes nothing to the question before it", async () => {
    const { posts } = scriptedChat([answeredWith("前の答え", "op-earlier"), refusedWith(403, "operation_refused"), answered]);
    renderChatPage();
    ask("前の質問");
    await screen.findByText("前の答え");
    ask(QUESTION);
    await press(states.d18Retry);
    await screen.findByText(ANSWER);
    expect(posts[2]?.turn).not.toContain("op-earlier");
  });
});

describe("a question the host may still be answering", () => {
  it("is read, not asked again", async () => {
    const { posts, reads } = scriptedChat([droppedMidway("op-1")], answeredWith(ANSWER, "op-1"));
    renderChatPage();
    ask(QUESTION);
    await press(states.d4Retry);
    await screen.findByText(ANSWER);
    expect(reads).toEqual(["op-1"]);
    expect(posts).toHaveLength(1);
    expect(askedBubbles()).toEqual([QUESTION]);
    expect(draft()).toBe("");
  });

  it("is read when the host's message names no ending", async () => {
    const { posts, reads } = scriptedChat([endedWith("Something went wrong. Please try again.", "op-1")], answeredWith(ANSWER, "op-1"));
    renderChatPage();
    ask(QUESTION);
    await press(states.d4Retry);
    await screen.findByText(ANSWER);
    expect(posts).toHaveLength(1);
    expect(reads).toEqual(["op-1"]);
  });

  it("gives the input box back when the read finds nothing", async () => {
    const { posts, reads } = scriptedChat([droppedMidway("op-1"), answered]);
    renderChatPage();
    ask(QUESTION);
    await press(states.d4Retry);
    await waitFor(() => { expect(reads).toEqual(["op-1"]); });
    await screen.findByPlaceholderText(ja.inputPlaceholder);
    ask("別の質問");
    await screen.findByText(ANSWER);
    expect(posts.map((post) => post.text)).toEqual([QUESTION, "別の質問"]);
  });

  it("lets no other question in while it is being read", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const { posts } = scriptedChat([droppedMidway("op-1"), answered]);
    server.use(http.get("*/v1/conversations/:sessionId/stream", async () => { await held; return answeredWith(ANSWER, "op-1")(SCRIPTED_SESSION); }));
    renderChatPage();
    ask(QUESTION);
    await press(states.d4Retry);
    ask("別の質問");
    release();
    await screen.findByText(ANSWER);
    expect(posts).toHaveLength(1);
    expect(askedBubbles()).toEqual([QUESTION]);
  });
});

describe("a question whose page was reloaded", () => {
  it("is asked again from the saved conversation once the host has ended it", async () => {
    const { posts } = scriptedChat([answered], endedWith("deadline_exceeded", "op-1"));
    savedQuestion(QUESTION, "op-1");
    renderChatPage(chatSearch({ session: SCRIPTED_SESSION }));
    await waitFor(() => { expect(askedBubbles()).toEqual([QUESTION]); });
    await press(states.d5Retry);
    await screen.findByText(ANSWER);
    expect(posts).toMatchObject([{ text: QUESTION, session: SCRIPTED_SESSION }]);
    expect(askedBubbles()).toEqual([QUESTION]);
  });

  it("is only read when the saved conversation does not hold it", async () => {
    const { posts, reads } = scriptedChat([answered], endedWith("deadline_exceeded", "op-elsewhere"));
    savedQuestion(QUESTION, "op-1");
    renderChatPage(chatSearch({ session: SCRIPTED_SESSION }));
    await press(states.d5Retry);
    await waitFor(() => { expect(reads).toHaveLength(2); });
    expect(posts).toEqual([]);
  });

  it("is only read while the host may still be answering it", async () => {
    const { posts, reads } = scriptedChat([answered], neverArrived);
    savedQuestion(QUESTION, "op-1");
    renderChatPage(chatSearch({ session: SCRIPTED_SESSION }));
    await press(states.d4Retry);
    await waitFor(() => { expect(reads.length).toBeGreaterThan(1); });
    expect(posts).toEqual([]);
  });
});
