/** @vitest-environment jsdom */
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { answeredWith, neverArrived, refusedWith, scriptedChat } from "../../msw/scripted-chat";
import { setLanguages } from "../_i18n";
import { renderChatPage } from "./_chat-page";
import { ask, askedBubbles, draft, press, write } from "./retry-journey";
import { applyCpuContentionBudget } from "./cpu-contention-budget";

// SUT: "Try again" on a question that may never have reached the host. It sends
// that question again under the key it already had, so a host that did receive
// it runs it once; it never reads, or shows, the answer to the question before.

applyCpuContentionBudget();

const { errorStates: states } = chatDictFor("ja");
const FIRST = "ユーフォの聖地", FIRST_ANSWER = "宇治をめぐる一日です。";
const SECOND = "ハルヒの聖地", SECOND_ANSWER = "西宮をめぐる一日です。";
const previousAnswer = answeredWith(FIRST_ANSWER, "op-1");

beforeEach(() => { setLanguages(["ja"]); sessionStorage.clear(); });

describe("a second question that did not get through", () => {
  it.each([
    ["the network", neverArrived, states.d4Retry],
    ["a server error", refusedWith(500), states.d18Retry],
    ["the rate limit", refusedWith(429), states.d10Retry],
    ["an expired sign-in", refusedWith(401), states.d8Resume],
    ["a turn still running", refusedWith(409, "turn_in_flight"), states.d15Retry],
  ] as const)("is asked again after %s", async (_cause, failure, retry) => {
    const { posts, reads } = scriptedChat([previousAnswer, failure, answeredWith(SECOND_ANSWER, "op-2")], previousAnswer);
    renderChatPage();
    ask(FIRST);
    await screen.findByText(FIRST_ANSWER);
    ask(SECOND);
    await press(retry);
    await screen.findByText(SECOND_ANSWER);
    expect(reads).toEqual([]);
    expect(screen.getAllByText(FIRST_ANSWER)).toHaveLength(1);
    expect(askedBubbles()).toEqual([FIRST, SECOND]);
    expect(posts.map((post) => post.text)).toEqual([FIRST, SECOND, SECOND]);
    expect(posts[2]).toEqual(posts[1]);
    expect(draft()).toBe("");
  });
});

describe("a first question that did not get through", () => {
  it("is asked again in the conversation it was first asked in", async () => {
    const { posts } = scriptedChat([neverArrived, answeredWith(FIRST_ANSWER, "op-1")]);
    renderChatPage();
    ask(FIRST);
    await press(states.d4Retry);
    await screen.findByText(FIRST_ANSWER);
    expect(posts).toHaveLength(2);
    expect(posts[0]?.session).toMatch(/^[0-9a-f-]{36}$/);
    expect(posts[1]).toEqual(posts[0]);
    expect(askedBubbles()).toEqual([FIRST]);
  });

  it("leaves no conversation in the address before the host has one", async () => {
    scriptedChat([neverArrived]);
    const router = renderChatPage();
    ask(FIRST);
    await screen.findByText(states.d4Message);
    expect(router.state.location.search).not.toHaveProperty("session");
  });
});

describe("a question whose words the visitor has changed since", () => {
  it("is asked again as it was, and leaves the new words in the input box", async () => {
    const { posts } = scriptedChat([neverArrived, answeredWith(FIRST_ANSWER, "op-1")]);
    renderChatPage();
    ask(FIRST);
    await screen.findByText(states.d4Message);
    write(SECOND);
    await press(states.d4Retry);
    await screen.findByText(FIRST_ANSWER);
    expect(posts.map((post) => post.text)).toEqual([FIRST, FIRST]);
    expect(draft()).toBe(SECOND);
  });
});

describe("a question whose retry fails too", () => {
  it("keeps its key and goes back to the input box", async () => {
    const { posts } = scriptedChat([neverArrived, refusedWith(500), answeredWith(FIRST_ANSWER, "op-1")]);
    renderChatPage();
    ask(FIRST);
    await press(states.d4Retry);
    await screen.findByText(states.d18Title);
    expect(draft()).toBe(FIRST);
    await press(states.d18Retry);
    await screen.findByText(FIRST_ANSWER);
    expect(new Set(posts.map((post) => post.turn)).size).toBe(1);
  });
});
