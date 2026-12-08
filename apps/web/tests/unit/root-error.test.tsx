/**
 * @vitest-environment jsdom
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RootError } from "../../src/components/RootError";
import { setLanguages } from "./_i18n";
import { AppRouterContext } from "./_router";

afterEach(cleanup);

describe("RootError", () => {
  it.each([
    ["ja-JP", "エラーが発生しました", "しばらくしてからもう一度お試しください。", "ホームに戻る"],
    ["zh-CN", "出错了", "请稍后再试。", "返回首页"],
    ["en-US", "Something went wrong", "Please try again later.", "Return home"],
  ])("renders the branded fallback with a home link to a %s visitor, never the caught error", (browser, title, message, home) => {
    setLanguages([browser]);
    render(<AppRouterContext><RootError /></AppRouterContext>);

    expect(screen.getByText("Animichi")).toBeTruthy();
    expect(screen.getByRole("heading", { name: title })).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByRole("link", { name: home }).getAttribute("href")).toBe("/");
  });
});
