/** @vitest-environment jsdom */
import { http } from "msw";
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { chatDictFor } from "../../../src/features/chat/i18n";
import type { FailureReasonReader } from "../../../../../workers/api/src/agent/views/watch-response";
import { publicFailureReason } from "../../../../../workers/api/src/agent/views/failure-reason";
import { CHAT_URL, chatStreamDropHandler, conversationMessagesHandler } from "../../msw/chat-handlers";
import { server } from "../../msw/node";
import { setLanguages } from "../_i18n";
import { chatSearch, renderChatPage } from "./_chat-page";
import { abortedNativeWatch } from "./_native-watch";
import { applyCpuContentionBudget } from "./cpu-contention-budget";

// SUT: what the chat page says about a turn the host ended. The stream is the
// edge's own native watch, so the two tiers are held to one wording of the reason.

applyCpuContentionBudget();

const ja = chatDictFor("ja");
const { d4Message, d5Message, d18Title, d18Message } = ja.errorStates;

beforeEach(() => { setLanguages(["ja"]); });

async function abortedTurn(failureReason: FailureReasonReader) {
  const native = await abortedNativeWatch(failureReason);
  onTestFinished(native.close);
  return native;
}

async function chatEndsFor(failureReason: FailureReasonReader) {
  const native = await abortedTurn(failureReason);
  server.use(http.post(CHAT_URL, () => native.response()));
}

function sendText(text: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: ja.send }));
}

describe("a turn the host cut off at its deadline", () => {
  it("is called a timeout", async () => {
    await chatEndsFor(() => Promise.resolve("deadline_exceeded"));
    renderChatPage();
    sendText("ユーフォ");
    expect(await screen.findByText(d5Message)).toBeTruthy();
    expect(screen.queryByText(d4Message)).toBeNull();
  });

  it("is still a timeout when the visitor comes back to it", async () => {
    const native = await abortedTurn(() => Promise.resolve("deadline_exceeded"));
    server.use(conversationMessagesHandler("s-1", []), http.get("*/v1/conversations/s-1/stream", () => native.response()));
    renderChatPage(chatSearch({ session: "s-1" }));
    expect(await screen.findByText(d5Message)).toBeTruthy();
  });

  it("does not make the next dropped connection a timeout", async () => {
    await chatEndsFor(() => Promise.resolve("deadline_exceeded"));
    renderChatPage();
    sendText("ユーフォ");
    await screen.findByText(d5Message);
    server.use(chatStreamDropHandler("search"));
    sendText("もう一度");
    expect(await screen.findByText(d4Message)).toBeTruthy();
    expect(screen.queryByText(d5Message)).toBeNull();
  });
});

describe("a turn the host ended for any other reason", () => {
  it.each([null, "quota_exhausted", "byok_credentials_lost", "authorization_revoked"])("is called unfinished on %s", async (recorded) => {
    await chatEndsFor(() => Promise.resolve(publicFailureReason(recorded)));
    renderChatPage();
    sendText("ユーフォ");
    expect(await screen.findByText(d18Title)).toBeTruthy();
    expect(screen.queryByText(d5Message)).toBeNull();
    expect(screen.queryByText(d4Message)).toBeNull();
  });

  it("is called unfinished when the reason cannot be read, and names no status of the healthy connection", async () => {
    await chatEndsFor(() => Promise.reject(new Error("Business database unavailable")));
    renderChatPage();
    sendText("ユーフォ");
    expect(await screen.findByText(d18Title)).toBeTruthy();
    expect(screen.getByText(d18Message.replace("{code}", "cancelled"))).toBeTruthy();
  });
});
