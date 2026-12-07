/** @vitest-environment jsdom */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatReturnTargetProvider } from "../../../src/features/chat/ChatReturnTarget";
import { TurnFailure } from "../../../src/features/chat/components/ErrorStates/TurnFailure";
import { UserBudgetExhausted } from "../../../src/features/chat/components/ErrorStates/UserBudgetExhausted";
import { UserQuotaExhausted } from "../../../src/features/chat/components/ErrorStates/UserQuotaExhausted";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { LOCALES } from "../../../src/i18n/locales";
import { renderWithLocale, setLanguages } from "../_i18n";

// The signed-in daily limits are refusals with a way out, not page states:
// the notice names the UTC-midnight recovery instant and hands the member a
// settings deep-link, while the composer stays fully usable for a member who
// has just wired up their own key.

const dict = chatDictFor("zh");
const RESETS_AT_MS = Date.UTC(2026, 6, 30, 15, 0);
beforeEach(() => { setLanguages(["zh"]); });
afterEach(cleanup);

function localTime(locale: string, resetsAtMs: number): string {
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(resetsAtMs);
}

describe("the signed-in quota notice (D19)", () => {
  it.each(LOCALES)("announces the refusal with the local recovery time in %s", (locale) => {
    const localized = chatDictFor(locale), copy = localized.errorStates;
    renderWithLocale(<UserQuotaExhausted dict={localized} locale={locale} resetsAtMs={RESETS_AT_MS} />);
    const status = screen.getByRole("status");
    expect(within(status).getByText(copy.d19Title)).toBeTruthy();
    expect(within(status).getByText(copy.d19MessageAt.replace("{time}", localTime(locale, RESETS_AT_MS)))).toBeTruthy();
    expect(status.getAttribute("aria-atomic")).toBe("true");
    const link = screen.getByRole("link", { name: localized.byok.openSettings });
    expect(link.getAttribute("aria-describedby")).toBe(status.id);
  });

  it("falls back to the timeless message when the server sent no instant", () => {
    renderWithLocale(<UserQuotaExhausted dict={dict} locale="zh" resetsAtMs={undefined} />);
    expect(screen.getByRole("status").textContent).toContain(dict.errorStates.d19Message);
  });

  it("offers the settings deep-link, never a login dialog or a retry button", () => {
    renderWithLocale(<ChatReturnTargetProvider sessionIdOf={() => "chat-123"}><UserQuotaExhausted dict={dict} locale="zh" resetsAtMs={RESETS_AT_MS} /></ChatReturnTargetProvider>);
    const url = new URL(screen.getByRole("link").getAttribute("href") ?? "", "http://localhost");
    expect(url.pathname).toBe("/settings");
    expect(url.hash).toBe("#api-key");
    expect([...url.searchParams.entries()]).toEqual([["session", "chat-123"]]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the shared signed-in budget notice (D20)", () => {
  it.each(LOCALES)("announces the shared pause with the local recovery time in %s", (locale) => {
    const localized = chatDictFor(locale), copy = localized.errorStates;
    renderWithLocale(<UserBudgetExhausted dict={localized} locale={locale} resetsAtMs={RESETS_AT_MS} />);
    const status = screen.getByRole("status");
    expect(within(status).getByText(copy.d20Title)).toBeTruthy();
    expect(within(status).getByText(copy.d20MessageAt.replace("{time}", localTime(locale, RESETS_AT_MS)))).toBeTruthy();
    const link = screen.getByRole("link", { name: localized.byok.openSettings });
    expect(link.getAttribute("aria-describedby")).toBe(status.id);
  });

  it("falls back to the timeless message when the server sent no instant", () => {
    renderWithLocale(<UserBudgetExhausted dict={dict} locale="zh" resetsAtMs={undefined} />);
    expect(screen.getByRole("status").textContent).toContain(dict.errorStates.d20Message);
  });
});

describe("TurnFailure routes the signed-in limits", () => {
  it("renders the quota notice for D19 without replaying the turn", () => {
    const view = { state: "D19", quotaResetsAtMs: RESETS_AT_MS, onRetry: vi.fn(), onExpiredResume: vi.fn(), recovering: false } as const;
    renderWithLocale(<TurnFailure view={view} dict={dict} locale="zh" />);
    expect(screen.getByRole("status").textContent).toContain(dict.errorStates.d19Title);
    expect(view.onRetry).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders the budget notice for D20", () => {
    const view = { state: "D20", quotaResetsAtMs: RESETS_AT_MS, onRetry: vi.fn(), onExpiredResume: vi.fn(), recovering: false } as const;
    renderWithLocale(<TurnFailure view={view} dict={dict} locale="zh" />);
    expect(screen.getByRole("status").textContent).toContain(dict.errorStates.d20Title);
  });
});
