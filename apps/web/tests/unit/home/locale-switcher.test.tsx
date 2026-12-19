/**
 * @vitest-environment jsdom
 *
 * SUT: `LocaleSwitcher` inside both the guest (`DoorwaySummary`) and signed-in
 * (`AppHome`) homepage headers — switching between `ja`, `zh`, and `en` updates
 * active state, persists the choice, and re-renders homepage copy.
 */
import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppHome } from "../../../src/components/home/AppHome";
import { DoorwaySummary } from "../../../src/features/seo/DoorwaySummary";
import { readStoredLocale } from "../../../src/lib/i18n/locale-storage";
import { server } from "../../msw/node";
import { popularEmptyHandler } from "../../msw/popular";
import { usersSavedRoutesEmptyHandler } from "../../msw/users";
import { renderWithLocale, setLanguages } from "../_i18n";
import { renderHome } from "./_render";

beforeEach(() => {
  localStorage.clear();
  setLanguages(["ja-JP"]);
  server.use(popularEmptyHandler, usersSavedRoutesEmptyHandler);
});

describe("LocaleSwitcher on DoorwaySummary", () => {
  it("switches language between ja, zh, and en and persists the choice", () => {
    renderWithLocale(<DoorwaySummary />);
    const group = screen.getByRole("group", { name: "言語" });
    expect(within(group).getByRole("button", { name: "日本語" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(group).getByRole("button", { name: "EN" }));
    expect(readStoredLocale()).toBe("en");
    expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "中文" }));
    expect(readStoredLocale()).toBe("zh");
    expect(screen.getByRole("button", { name: "登录" })).toBeTruthy();
  });
});

describe("LocaleSwitcher on AppHome", () => {
  it("switches language directly from the signed-in homepage header", async () => {
    renderHome(<AppHome onSearch={vi.fn()} />);
    expect(screen.getByText("ログイン中")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "EN" }));
    expect(screen.getByText("Signed in")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Build a route" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/settings");
    expect(await screen.findByText("No popular titles yet")).toBeTruthy();
  });
});
