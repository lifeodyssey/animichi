/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RouteDetailPendingState } from "../../../src/features/route-detail/components/RouteDetailStates";
import { AppRouterContext } from "../_router";
import { setLanguages } from "../_i18n";

afterEach(cleanup);

describe("RouteDetailPendingState", () => {
  it.each([["ja-JP", "読み込み中"], ["zh-CN", "加载中"], ["en-US", "Loading"]])("announces the loading route to a %s visitor", (browser, label) => {
    setLanguages([browser]);
    render(<AppRouterContext><RouteDetailPendingState /></AppRouterContext>);
    expect(screen.getByRole("status", { name: label })).toBeTruthy();
  });
});
