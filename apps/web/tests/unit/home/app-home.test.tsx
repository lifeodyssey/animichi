/**
 * @vitest-environment jsdom
 */
import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppHome } from "../../../src/components/home/AppHome";
import { server } from "../../msw/node";
import { popularEmptyHandler } from "../../msw/popular";
import {
  savedRoute,
  usersSavedRoutesAllStagesHandler,
  usersSavedRoutesEmptyHandler,
} from "../../msw/users";
import { setLanguages } from "../_i18n";
import { renderHome } from "./_render";

beforeEach(() => {
  setLanguages(["ja-JP"]);
  server.use(popularEmptyHandler, usersSavedRoutesEmptyHandler);
});

describe("AppHome composition", () => {
  it("wires the search box submit to the onSearch handler", () => {
    const onSearch = vi.fn();
    renderHome(<AppHome onSearch={onSearch} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Suzume" } });
    fireEvent.click(screen.getByRole("button", { name: "ルートを作る" }));
    expect(onSearch).toHaveBeenCalledWith("Suzume");
  });

  it("always offers the new-pilgrimage entry into a fresh chat", () => {
    renderHome(<AppHome onSearch={vi.fn()} />);
    expect(screen.getByRole("link", { name: "新しい巡礼" }).getAttribute("href")).toBe("/chat");
  });

  it("shows the saved routes, the new-pilgrimage entry and the ranking together", async () => {
    server.use(usersSavedRoutesAllStagesHandler);
    renderHome(<AppHome onSearch={vi.fn()} />);
    expect(await screen.findByText(savedRoute.title)).toBeTruthy();
    expect(screen.getByRole("link", { name: "新しい巡礼" })).toBeTruthy();
    expect(await screen.findByText("まだ人気の作品がありません")).toBeTruthy();
    expect(screen.queryByText("続きから")).toBeNull();
  });

  it("renders the top bar with signed-in indicator, language switcher, and settings link", () => {
    renderHome(<AppHome onSearch={vi.fn()} />);
    expect(screen.getByText("ログイン中")).toBeTruthy();
    expect(screen.getByRole("group", { name: "言語" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "設定" }).getAttribute("href")).toBe("/settings");
  });

  it("submits a quick example query chip into onSearch", () => {
    const onSearch = vi.fn();
    renderHome(<AppHome onSearch={onSearch} />);
    fireEvent.click(screen.getByRole("button", { name: "君の名は。" }));
    expect(onSearch).toHaveBeenCalledWith("君の名は。");
  });
});

const LOCALE_COPY = [
  { tag: "ja-JP", cta: "ルートを作る", pilgrimage: "新しい巡礼", popularEmpty: "まだ人気の作品がありません" },
  { tag: "zh-CN", cta: "生成路线", pilgrimage: "新的巡礼", popularEmpty: "暂时还没有人气作品" },
  { tag: "en-US", cta: "Build a route", pilgrimage: "New pilgrimage", popularEmpty: "No popular titles yet" },
] as const;

describe("AppHome i18n", () => {
  it.each(LOCALE_COPY)("renders the home entry points for $tag", async ({ tag, cta, pilgrimage, popularEmpty }) => {
    setLanguages([tag]);
    renderHome(<AppHome onSearch={vi.fn()} />);
    expect(screen.getByRole("link", { name: pilgrimage })).toBeTruthy();
    expect(screen.getByRole("button", { name: cta })).toBeTruthy();
    expect(await screen.findByText(popularEmpty)).toBeTruthy();
  });
});
