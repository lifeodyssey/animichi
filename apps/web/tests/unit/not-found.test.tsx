/**
 * @vitest-environment jsdom
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NotFound } from "../../src/components/NotFound";
import { setLanguages } from "./_i18n";
import { AppRouterContext } from "./_router";

afterEach(cleanup);

describe("NotFound", () => {
  it.each([
    ["ja-JP", "ページが見つかりません", "ホームに戻る"],
    ["zh-CN", "找不到这个页面", "返回首页"],
    ["en-US", "Page not found", "Return home"],
  ])("renders the fallback brand, status, and home link to a %s visitor", (browser, message, home) => {
    setLanguages([browser]);
    render(<AppRouterContext><NotFound /></AppRouterContext>);

    expect(screen.getByText("Animichi")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "404" })).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByRole("link", { name: home }).getAttribute("href")).toBe("/");
  });
});
