/** @vitest-environment jsdom */
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { clearAuthToken } from "../../../src/lib/auth/auth-session";
import { saveByokConfig } from "../../../src/lib/byok/byok-storage";
import { conversationsListHandler } from "../../msw/chat-handlers";
import { answeredWith, endedWith, refusedWith, savedQuestion, scriptedChat, SCRIPTED_SESSION } from "../../msw/scripted-chat";
import { server } from "../../msw/node";
import { setLanguages } from "../_i18n";
import { chatSearch, renderChatPage } from "./_chat-page";
import { press } from "./retry-journey";
import { applyCpuContentionBudget } from "./cpu-contention-budget";

// SUT: the retry of a retry the host refused. The host keeps a refused key
// refused for good, so once the visitor has done what the refusal told them to,
// or waited the day out, the question has to go out under another.

const { fetchAuthToken } = vi.hoisted(() => ({ fetchAuthToken: vi.fn<() => Promise<string | undefined>>() }));
vi.mock(import("../../../src/lib/auth/neon-auth"), async (load) => ({ ...await load(), fetchAuthToken }));

applyCpuContentionBudget();

const { errorStates: states } = chatDictFor("ja");
const QUESTION = "ユーフォの聖地", ANSWER = "宇治をめぐる一日です。";
const TODAY = new Date("2026-12-09T12:00:00Z"), TOMORROW = new Date("2026-12-10T00:00:00Z");
const API_KEY = "sk-visitor-secret";

const signIn = () => { clearAuthToken(); fetchAuthToken.mockResolvedValue(`header.${btoa(JSON.stringify({ exp: TOMORROW.getTime() }))}.signature`); };
const useOwnKey = () => { signIn(); saveByokConfig({ provider: "anthropic", apiKey: API_KEY, model: "claude" }); };
const waitForTomorrow = () => { vi.setSystemTime(TOMORROW); };
const changeNothing = () => undefined;

beforeEach(() => {
  setLanguages(["ja"]);
  sessionStorage.clear();
  clearAuthToken();
  fetchAuthToken.mockResolvedValue(undefined);
  vi.useFakeTimers({ toFake: ["Date"], now: TODAY });
});

afterEach(() => { clearAuthToken(); vi.useRealTimers(); });

/** Open the conversation, whose question timed out, and ask it again. */
async function retryInNewPage(answer: ReturnType<typeof answeredWith>) {
  const { posts } = scriptedChat([answer], endedWith("deadline_exceeded", "op-1"));
  savedQuestion(QUESTION, "op-1");
  server.use(conversationsListHandler([]));
  renderChatPage(chatSearch({ session: SCRIPTED_SESSION }));
  await screen.findByText(QUESTION, { selector: ".chat-message--user .chat-bubble" });
  await press(states.d5Retry);
  await waitFor(() => { expect(posts).toHaveLength(1); });
  return posts[0]?.turn;
}

async function refusedThenRetried(change: () => void) {
  const refused = await retryInNewPage(refusedWith(403, "anon_quota_exhausted"));
  cleanup();
  change();
  const retried = await retryInNewPage(answeredWith(ANSWER, "op-2"));
  await screen.findByText(ANSWER);
  return { refused, retried };
}

describe("a retry the host refused for the day", () => {
  it.each([
    ["the visitor signs in", signIn],
    ["the visitor brings their own key", useOwnKey],
    ["the next day begins", waitForTomorrow],
  ] as const)("goes out under another key once %s", async (_change, change) => {
    const { refused, retried } = await refusedThenRetried(change);
    expect(retried).not.toBe(refused);
  });

  it("keeps its key while nothing has changed, so that no tab can run it twice", async () => {
    const { refused, retried } = await refusedThenRetried(changeNothing);
    expect(retried).toBe(refused);
  });

  it("never carries the visitor's own key in it", async () => {
    const { retried } = await refusedThenRetried(useOwnKey);
    expect(retried).not.toContain(API_KEY);
  });

  it("tells a signed-in visitor's turn from one on their own key", async () => {
    signIn();
    const { refused, retried } = await refusedThenRetried(useOwnKey);
    expect(retried).not.toBe(refused);
  });
});
