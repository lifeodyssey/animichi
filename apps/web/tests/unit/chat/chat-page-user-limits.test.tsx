/** @vitest-environment jsdom */
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { setLanguages } from "../_i18n";
import { chatTurnsAnswered } from "../../msw/chat-answered";
import { chatUserLimitHandler } from "../../msw/chat-handlers";
import { server } from "../../msw/node";
import { renderChatPage } from "./_chat-page";
import { applyCpuContentionBudget } from "./cpu-contention-budget";

// SUT: the chat page's whole way from `/v1/chat`'s signed-in limit refusal to
// the notice. The reset instant the refusal carries has to reach the member:
// lost on the way, the notice falls back to saying only that it resets daily.

applyCpuContentionBudget();

const ja = chatDictFor("ja");
const RESETS_AT = "2099-01-01T00:00:00Z";
/** Computed here, not via the production formatter, so the copy is really pinned. */
const RESET_TIME = new Intl.DateTimeFormat("ja", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
  .format(Date.parse(RESETS_AT));

beforeEach(() => {
  setLanguages(["ja"]);
  sessionStorage.clear();
});

describe("a refused signed-in turn says when the allowance returns", () => {
  it.each([
    ["user_quota_exhausted", ja.errorStates.d19Title],
    ["user_budget_exhausted", ja.errorStates.d20Title],
  ] as const)("on %s", async (code, title) => {
    server.use(chatUserLimitHandler(code, RESETS_AT));
    const refused = chatTurnsAnswered();
    renderChatPage();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "ユーフォ" } });
    fireEvent.click(screen.getByRole("button", { name: ja.send }));
    await refused;
    const notice = (await screen.findByText(title)).closest("[role=status]");
    expect(notice?.textContent).toContain(RESET_TIME);
  });
});
