/** @vitest-environment jsdom */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatReturnTargetProvider } from "../../../src/features/chat/ChatReturnTarget";
import { TurnFailure } from "../../../src/features/chat/components/ErrorStates/TurnFailure";
import { UserLimitReached } from "../../../src/features/chat/components/ErrorStates/UserLimitReached";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { LOCALES } from "../../../src/i18n/locales";
import type { Locale } from "../../../src/i18n/locales";
import { renderWithLocale, setLanguages } from "../_i18n";

// The notice a signed-in member sees when a daily limit refuses the turn. It
// has to say three things: which allowance is used up, when it comes back, and
// that their own API key keeps the conversation going now.

const dict = chatDictFor("zh");
const RESETS_AT_MS = Date.UTC(2026, 6, 30, 15, 0);
const TITLES = {
  D19: { zh: "你今天的免费额度用完了", ja: "今日の無料枠を使い切ったよ", en: "You've used up your free messages for today" },
  D20: { zh: "今天大家共用的免费额度用完了", ja: "みんなで使う今日の無料枠がなくなったよ", en: "Today's free chat is used up for everyone" },
} as const;
const OWN_KEY: Readonly<Record<Locale, string>> = { zh: "自己的 API 密钥", ja: "自分のAPIキー", en: "your own API key" };
const ACTION: Readonly<Record<Locale, string>> = { zh: "填写 API 密钥", ja: "APIキーを設定する", en: "Add your API key" };
const CASES = LOCALES.flatMap((locale) => (["D19", "D20"] as const).map((state) => ({ locale, state })));

beforeEach(() => { setLanguages(["zh"]); });
afterEach(cleanup);

function localTime(locale: string, resetsAtMs: number): string {
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(resetsAtMs);
}

describe("the signed-in daily limit notice", () => {
  it.each(CASES)("says what ran out, when it returns and how to go on in $locale ($state)", ({ locale, state }) => {
    renderWithLocale(<UserLimitReached state={state} dict={chatDictFor(locale)} locale={locale} resetsAtMs={RESETS_AT_MS} />);
    const status = screen.getByRole("status");
    expect(within(status).getByText(TITLES[state][locale])).toBeTruthy();
    expect(status.textContent).toContain(localTime(locale, RESETS_AT_MS));
    expect(status.textContent).toContain(OWN_KEY[locale]);
    expect(status.getAttribute("aria-atomic")).toBe("true");
  });

  it.each(CASES)("invites a member who never set a key to add one in $locale ($state)", ({ locale, state }) => {
    renderWithLocale(<UserLimitReached state={state} dict={chatDictFor(locale)} locale={locale} resetsAtMs={RESETS_AT_MS} />);
    const link = screen.getByRole("link", { name: ACTION[locale] });
    expect(link.getAttribute("aria-describedby")).toBe(screen.getByRole("status").id);
  });

  it.each(CASES)("keeps the way out when the server sent no instant in $locale ($state)", ({ locale, state }) => {
    renderWithLocale(<UserLimitReached state={state} dict={chatDictFor(locale)} locale={locale} resetsAtMs={undefined} />);
    const status = screen.getByRole("status");
    expect(status.textContent).not.toContain("{time}");
    expect(status.textContent).toContain(OWN_KEY[locale]);
  });

  it("offers the settings deep-link, never a login dialog or a retry button", () => {
    renderWithLocale(<ChatReturnTargetProvider sessionIdOf={() => "chat-123"}><UserLimitReached state="D19" dict={dict} locale="zh" resetsAtMs={RESETS_AT_MS} /></ChatReturnTargetProvider>);
    const url = new URL(screen.getByRole("link").getAttribute("href") ?? "", "http://localhost");
    expect(url.pathname).toBe("/settings");
    expect(url.hash).toBe("#api-key");
    expect([...url.searchParams.entries()]).toEqual([["session", "chat-123"]]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("TurnFailure routes the signed-in limits", () => {
  it.each(["D19", "D20"] as const)("renders the %s notice without replaying the turn", (state) => {
    const view = { state, quotaResetsAtMs: RESETS_AT_MS, onRetry: vi.fn(), onExpiredResume: vi.fn(), recovering: false } as const;
    renderWithLocale(<TurnFailure view={view} dict={dict} locale="zh" />);
    expect(screen.getByText(TITLES[state].zh)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(localTime("zh", RESETS_AT_MS));
    expect(view.onRetry).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
